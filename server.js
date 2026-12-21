import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import Database from "better-sqlite3";
import { WebSocketServer } from "ws";
import { randomUUID } from "node:crypto";

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-this-secret";
const db = new Database(path.join(__dirname, "krikbuzz.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS balls(id TEXT PRIMARY KEY, match_id TEXT NOT NULL, seq INTEGER NOT NULL, innings INTEGER NOT NULL, over_number INTEGER NOT NULL, ball_number INTEGER NOT NULL, batter TEXT NOT NULL, bowler TEXT NOT NULL, runs INTEGER NOT NULL, extras INTEGER NOT NULL, total_runs INTEGER NOT NULL, is_wicket INTEGER NOT NULL, is_legal INTEGER NOT NULL, delivery_type TEXT NOT NULL, commentary TEXT, created_at TEXT NOT NULL, UNIQUE(match_id, seq));
CREATE TABLE IF NOT EXISTS predictions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, match_id TEXT NOT NULL, innings INTEGER NOT NULL, over_number INTEGER NOT NULL, bucket TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'locked', UNIQUE(user_id, match_id, innings, over_number));
CREATE TABLE IF NOT EXISTS chat(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, match_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS match_state(match_id TEXT PRIMARY KEY, innings INTEGER NOT NULL, legal_balls INTEGER NOT NULL, runs INTEGER NOT NULL, wickets INTEGER NOT NULL, seq INTEGER NOT NULL, status TEXT NOT NULL);
`);
const now = () => new Date().toISOString();
const demo = db.prepare("SELECT match_id FROM match_state WHERE match_id='demo'").get();
if (!demo) db.prepare("INSERT INTO match_state VALUES('demo',1,0,0,0,0,'live')").run();

const adminEmail = (process.env.ADMIN_EMAIL || "admin@krikbuzz.local").toLowerCase();
if (!db.prepare("SELECT id FROM users WHERE email=?").get(adminEmail)) {
  const hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD || "ChangeMe123!", 10);
  db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?)").run(randomUUID(), "Krikbuzz Admin", adminEmail, hash, "admin", now());
}

app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

function tokenFor(user) { return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: "7d" }); }
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  try {
    if (!header.startsWith("Bearer ")) throw new Error("Missing token");
    const payload = jwt.verify(header.slice(7), JWT_SECRET);
    const user = db.prepare("SELECT id,name,email,role FROM users WHERE id=?").get(payload.sub);
    if (!user) throw new Error("Unknown user");
    req.user = user; next();
  } catch { res.status(401).json({ error: "Authentication required" }); }
}
function admin(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin access required" });
  next();
}
function state() { return db.prepare("SELECT * FROM match_state WHERE match_id='demo'").get(); }
function scorecard() {
  const s = state();
  const balls = db.prepare("SELECT * FROM balls WHERE match_id='demo' ORDER BY seq DESC LIMIT 12").all().reverse();
  const overs = `${Math.floor(s.legal_balls / 6)}.${s.legal_balls % 6}`;
  return { id: "demo", team1: "IND", team2: "AUS", tournament: "Krikbuzz Live Demo Series", venue: "Krikbuzz Arena", status: s.status, innings: s.innings, runs: s.runs, wickets: s.wickets, legalBalls: s.legal_balls, overs, runRate: s.legal_balls ? Number((s.runs / (s.legal_balls / 6)).toFixed(2)) : 0, recent: balls.map(b => ({ seq:b.seq, label:b.delivery_type === "Wicket" ? "W" : b.total_runs === 0 ? "•" : String(b.total_runs), commentary:b.commentary })) };
}
function broadcast(matchId, payload) {
  const msg = JSON.stringify(payload);
  for (const client of wss.clients) if (client.readyState === 1 && client.matchId === matchId) client.send(msg);
}
async function generateCommentary(ball) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return ball.is_wicket ? `${ball.batter} is dismissed! A big moment in the match.` : ball.total_runs === 6 ? `${ball.batter} launches it for six!` : ball.total_runs === 4 ? `${ball.batter} finds the boundary for four.` : `${ball.batter} works the delivery for ${ball.total_runs} run${ball.total_runs === 1 ? "" : "s"}.`;
  try {
    const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
    const prompt = `Write one short cricket commentary sentence using ONLY these facts. Do not add stats or events. Batter:${ball.batter}; Bowler:${ball.bowler}; runs:${ball.total_runs}; wicket:${!!ball.is_wicket}; delivery:${ball.delivery_type}.`;
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({contents:[{parts:[{text:prompt}]}]}) });
    if (!r.ok) throw new Error("AI request failed");
    const j = await r.json();
    return j.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "Delivery recorded.";
  } catch { return "Delivery recorded. AI commentary is temporarily unavailable."; }
}
const batters = ["A. Sharma","V. Kohli","S. Iyer","K. Rahul","H. Pandya","R. Jadeja"];
const bowlers = ["P. Cummins","M. Starc","J. Hazlewood","A. Zampa"];
let simulatorBusy = false;
async function simulateBall() {
  if (simulatorBusy) return;
  simulatorBusy = true;
  try {
    const s = state();
    if (s.status !== "live") return;
    const outcomes = [0,0,1,1,1,2,2,3,4,4,6,"W","WD"];
    const outcome = outcomes[Math.floor(Math.random() * outcomes.length)];
    const legal = outcome !== "WD";
    const wicket = outcome === "W";
    const runs = typeof outcome === "number" ? outcome : 0;
    const extras = outcome === "WD" ? 1 : 0;
    const total = runs + extras;
    const nextLegal = s.legal_balls + (legal ? 1 : 0);
    const nextWickets = s.wickets + (wicket ? 1 : 0);
    const seq = s.seq + 1;
    const overNumber = Math.floor(s.legal_balls / 6);
    const ballNumber = (s.legal_balls % 6) + 1;
    const ball = { id:randomUUID(), match_id:"demo", seq, innings:s.innings, over_number:overNumber, ball_number:ballNumber, batter:batters[Math.floor(Math.random()*batters.length)], bowler:bowlers[Math.floor(Math.random()*bowlers.length)], runs, extras, total_runs:total, is_wicket:wicket?1:0, is_legal:legal?1:0, delivery_type:wicket?"Wicket":outcome==="WD"?"Wide":runs===6?"Six":runs===4?"Four":"Runs", created_at:now() };
    const tx = db.transaction(() => {
      db.prepare("INSERT INTO balls VALUES(@id,@match_id,@seq,@innings,@over_number,@ball_number,@batter,@bowler,@runs,@extras,@total_runs,@is_wicket,@is_legal,@delivery_type,NULL,@created_at)").run(ball);
      db.prepare("UPDATE match_state SET legal_balls=?,runs=?,wickets=?,seq=? WHERE match_id='demo'").run(nextLegal, s.runs+total, nextWickets, seq);
    });
    tx();
    const event = { type:"ball", seq, matchId:"demo", innings:ball.innings, over:ball.over_number, ball:ball.ball_number, batter:ball.batter, bowler:ball.bowler, runs, extras, totalRuns:total, wickets:nextWickets, deliveryType:ball.delivery_type, commentary:null, scoreboard:scorecard() };
    broadcast("demo", event);
    generateCommentary(ball).then(commentary => {
      db.prepare("UPDATE balls SET commentary=? WHERE id=?").run(commentary, ball.id);
      broadcast("demo", { type:"commentary", seq, commentary });
    });
    if (nextLegal >= 120 || nextWickets >= 10) {
      db.prepare("UPDATE match_state SET innings=CASE WHEN innings=1 THEN 2 ELSE 1 END, legal_balls=0, runs=0, wickets=0, status='live' WHERE match_id='demo'").run();
    }
    finishPredictionsIfOver("demo", s.innings, overNumber, nextLegal);
  } finally { simulatorBusy = false; }
}
function finishPredictionsIfOver(matchId, innings, over, nextLegal) {
  if (nextLegal % 6 !== 0 || nextLegal === 0) return;
  const rows = db.prepare("SELECT id,bucket FROM predictions WHERE match_id=? AND innings=? AND over_number=? AND status='locked'").all(matchId, innings, over);
  const balls = db.prepare("SELECT COALESCE(SUM(total_runs),0) AS total FROM balls WHERE match_id=? AND innings=? AND over_number=?").get(matchId, innings, over);
  const actual = balls.total <= 5 ? "0-5" : balls.total <= 10 ? "6-10" : "11+";
  const rank = {"0-5":0,"6-10":1,"11+":2};
  const update = db.prepare("UPDATE predictions SET points=?,status='scored' WHERE id=?");
  for (const p of rows) update.run(p.bucket===actual?10:Math.abs(rank[p.bucket]-rank[actual])===1?3:0, p.id);
}
setInterval(simulateBall, 3000);

app.get("/api/health", (_req,res) => res.json({status:"ok"}));
app.post("/api/auth/signup", async (req,res) => {
  const {email,password,name} = req.body || {};
  if (!email || !password || !name || String(password).length < 8) return res.status(400).json({error:"Name, valid email and password (8+ characters) are required"});
  try {
    const user = {id:randomUUID(),name:String(name).trim(),email:String(email).toLowerCase().trim(),role:"fan"};
    const hash = await bcrypt.hash(password,10);
    db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?)").run(user.id,user.name,user.email,hash,user.role,now());
    res.status(201).json({token:tokenFor(user),user});
  } catch { res.status(409).json({error:"An account with this email may already exist"}); }
});
app.post("/api/auth/login", async (req,res) => {
  const {email,password} = req.body || {};
  const row = db.prepare("SELECT * FROM users WHERE email=?").get(String(email||"").toLowerCase().trim());
  if (!row || !(await bcrypt.compare(password||"",row.password_hash))) return res.status(401).json({error:"Invalid email or password"});
  const user = {id:row.id,name:row.name,email:row.email,role:row.role};
  res.json({token:tokenFor(user),user});
});
app.get("/api/matches", (_req,res) => res.json([scorecard()]));
app.get("/api/matches/:id", (req,res) => req.params.id==="demo" ? res.json(scorecard()) : res.status(404).json({error:"Match not found"}));
app.get("/api/matches/:id/balls", (req,res) => {
  if(req.params.id!=="demo") return res.status(404).json({error:"Match not found"});
  const since = Math.max(0,Number(req.query.since||0));
  const balls = db.prepare("SELECT seq,innings,over_number AS over,ball_number AS ball,batter,bowler,runs,extras,total_runs AS totalRuns,is_wicket AS isWicket,is_legal AS isLegal,delivery_type AS deliveryType,commentary,created_at AS createdAt FROM balls WHERE match_id=? AND seq>? ORDER BY seq ASC LIMIT 2000").all("demo",since);
  res.json({balls});
});
app.post("/api/matches/:id/predictions", auth, (req,res) => {
  const {innings,over,bucket} = req.body||{};
  if(![ "0-5","6-10","11+" ].includes(bucket) || !Number.isInteger(innings) || !Number.isInteger(over) || over<0) return res.status(400).json({error:"Invalid prediction"});
  const s=state();
  if(innings!==s.innings || over!==Math.floor(s.legal_balls/6) || s.legal_balls%6!==0) return res.status(409).json({error:"Predictions are locked once the over starts"});
  try {
    db.prepare("INSERT INTO predictions(id,user_id,match_id,innings,over_number,bucket) VALUES(?,?,?,?,?,?)").run(randomUUID(),req.user.id,"demo",innings,over,bucket);
    res.status(201).json({message:"Prediction locked",bucket});
  } catch { res.status(409).json({error:"You have already predicted for this over"}); }
});
app.get("/api/matches/:id/leaderboard", (_req,res) => {
  const rows=db.prepare("SELECT u.name, SUM(p.points) AS points, COUNT(*) AS predictions, SUM(CASE WHEN p.points=10 THEN 1 ELSE 0 END) AS correct FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id='demo' GROUP BY u.id ORDER BY points DESC,correct DESC LIMIT 100").all();
  res.json({leaderboard:rows});
});
app.post("/api/matches/:id/chat", auth, (req,res) => {
  const text=String(req.body?.text||"").trim();
  if(!text || text.length>400) return res.status(400).json({error:"Message must be 1–400 characters"});
  const recent=db.prepare("SELECT COUNT(*) AS n FROM chat WHERE user_id=? AND created_at>datetime('now','-10 seconds')").get(req.user.id).n;
  if(recent>=5) return res.status(429).json({error:"Rate limit: maximum 5 messages per 10 seconds"});
  const abusive=/(kill yourself|racial slur|threaten|go die)/i.test(text);
  if(abusive) return res.status(422).json({error:"Message rejected by moderation"});
  const message={id:randomUUID(),userId:req.user.id,name:req.user.name,text,createdAt:now()};
  db.prepare("INSERT INTO chat VALUES(?,?,?,?,?,?)").run(message.id,message.userId,"demo",message.name,message.text,message.createdAt);
  broadcast("demo",{type:"chat",message});
  res.status(201).json({message});
});
app.get("/api/matches/:id/chat", (_req,res) => res.json({messages:db.prepare("SELECT id,user_id AS userId,name,text,created_at AS createdAt FROM chat WHERE match_id='demo' ORDER BY created_at DESC LIMIT 50").all().reverse()}));
app.post("/api/matches/:id/ask", async (req,res) => {
  const q=String(req.body?.question||"").trim();
  if(!q) return res.status(400).json({error:"Question is required"});
  const top=db.prepare("SELECT batter,SUM(runs) AS runs FROM balls WHERE match_id='demo' AND innings=? GROUP BY batter ORDER BY runs DESC LIMIT 1").get(state().innings);
  const s=state();
  let answer;
  if(/top scorer|most runs|highest scorer/i.test(q)) answer=top?`${top.batter} is the top scorer in the current innings with ${top.runs} runs recorded in the simulator.`:"The stored match data does not contain a scorer yet.";
  else if(/how many runs|current score|score now/i.test(q)) answer=`The current score is ${s.runs}/${s.wickets} after ${Math.floor(s.legal_balls/6)}.${s.legal_balls%6} overs.`;
  else if(/how many wickets/i.test(q)) answer=`${s.wickets} wickets have fallen in the current innings.`;
  else if(/run rate/i.test(q)) answer=`The current run rate is ${s.legal_balls ? (s.runs/(s.legal_balls/6)).toFixed(2) : "0.00"}.`;
  else answer="I can't reliably answer that from the match data currently stored. Try asking about the current score, wickets, run rate or top scorer.";
  res.json({answer});
});
app.post("/api/matches/:id/simulate", auth, admin, (_req,res) => { simulateBall(); res.json({message:"Simulation event requested"}); });

server.on("upgrade",(req,socket,head)=>{
  const url=new URL(req.url,"http://localhost");
  if(url.pathname!=="/ws" || url.searchParams.get("matchId")!=="demo"){socket.destroy();return;}
  wss.handleUpgrade(req,socket,head,ws=>{
    ws.matchId="demo";
    const since=Math.max(0,Number(url.searchParams.get("since")||0));
    const replay=db.prepare("SELECT seq,innings,over_number AS over,ball_number AS ball,batter,bowler,runs,extras,total_runs AS totalRuns,is_wicket AS isWicket,is_legal AS isLegal,delivery_type AS deliveryType,commentary FROM balls WHERE match_id='demo' AND seq>? ORDER BY seq ASC").all(since);
    ws.send(JSON.stringify({type:"replay-start",count:replay.length}));
    for(const ball of replay) ws.send(JSON.stringify({type:"ball",matchId:"demo",...ball}));
    ws.send(JSON.stringify({type:"replay-complete",lastSeq:replay.at(-1)?.seq||since}));
    wss.emit("connection",ws,req);
  });
});
wss.on("connection",ws=>{ws.isAlive=true;ws.on("pong",()=>ws.isAlive=true);});
setInterval(()=>{for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;ws.ping();}},30000);
server.listen(PORT,()=>console.log(`Krikbuzz Live running at http://localhost:${PORT}`));
