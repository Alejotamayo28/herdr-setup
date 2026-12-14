import json, os, tempfile, unittest, sqlite3
from pathlib import Path
import tracker as t

class Events(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        t.HOME=Path(temp.name)
        t.STATE=t.HOME/"state"
        t.EVENTS=t.STATE/"events"
        os.environ.update(HC_SCOPE="test", CODEX_HOME=str(t.HOME/".codex"),CLAUDE_CONFIG_DIR=str(t.HOME/".claude"))

    def event(self,kind,aid=None,term="t1",sid="root",provider="codex",**kw):
        os.environ["HC_TERMINAL_ID"]=term
        t.receive(provider,dict(hook_event_name=kind,session_id=sid,agent_id=aid,agent_type="Worker",prompt="PRIVATE",**kw))

    def test_isolation(self):
        for term in ("t1","t2"):
            self.event("SessionStart",term=term,sid=term)
            self.event("SubagentStart","worker",term=term,sid=term)
        self.event("SubagentStop","worker",sid="t2")
        self.event("SubagentStop","worker",sid="t1")
        data=t.snapshot(["t1","t2"])
        self.assertEqual(data["t1"]["nodes"]["worker"]["status"],"completed")
        self.assertEqual(data["t2"]["nodes"]["worker"]["status"],"working")
        self.assertNotIn("PRIVATE",(t.EVENTS/"t1.json").read_text())
        self.event("SessionEnd",sid="t1")
        self.assertNotIn("t1", t.snapshot(["t1"]))

    def test_cleanup(self):
        self.event("SessionStart")
        self.event("SubagentStart","x")
        self.event("SubagentStart","y")
        self.event("SubagentStop","x")
        self.event("SubagentStart","x")
        self.event("UserPromptSubmit",turn_id="new")
        self.assertEqual(list(t.snapshot(["t1"])["t1"]["nodes"]),["y"])

    def test_claude(self):
        folder=t.HOME/".claude/projects/proj/root/subagents"
        folder.mkdir(parents=True)
        self.event("SessionStart",provider="claude")
        self.event("SubagentStart","xyz",provider="claude")
        (folder/"agent-xyz.meta.json").write_text(json.dumps(dict(description="Check",finished=True)))
        child=t.snapshot(["t1"])["t1"]["nodes"]["xyz"]
        self.assertEqual(child["status"],"completed")
        self.assertEqual(child["description"],"Check")

    def test_codex(self):
        self.event("SessionStart")
        base=t.HOME/".codex"
        base.mkdir()
        log=base/"log"
        log.write_text(json.dumps(dict(type="event_msg",payload=dict(type="turn_aborted"))))
        db=sqlite3.connect(base/"state_5.sqlite")
        db.executescript("create table threads(id,agent_role,agent_nickname,model,created_at_ms,rollout_path);create table thread_spawn_edges(parent_thread_id,child_thread_id);insert into thread_spawn_edges values ('root','x'),('x','y');")
        for id in ("x","y"):
            db.execute("insert into threads values (?, 'tester',null,null,?,?)",(id,t.now(),str(log)))
        db.execute("update threads set agent_role=null,agent_nickname='Leibniz' where id='x'")
        db.execute("update threads set agent_nickname='Euler' where id='y'")
        db.commit()
        db.close()
        nodes=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertEqual(nodes["x"]["name"],"Leibniz")
        self.assertFalse(nodes["x"]["nickname"])
        child=nodes["y"]
        self.assertEqual(child["name"],"tester")
        self.assertEqual(child["nickname"],"Euler")
        self.assertEqual(child["parentId"],"x")
        self.assertEqual(child["status"],"cancelled")

if __name__=="__main__": unittest.main()
