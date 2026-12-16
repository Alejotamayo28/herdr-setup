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
        for key in ("PI_CODING_AGENT_DIR","PI_CODING_AGENT_SESSION_DIR"):
            os.environ.pop(key,None)
        os.environ.update(HC_SCOPE="test", CODEX_HOME=str(t.HOME/".codex"),
                          CLAUDE_CONFIG_DIR=str(t.HOME/".claude"))

    def event(self,kind,aid=None,term="t1",sid="root",provider="codex",**kw):
        os.environ["HC_TERMINAL_ID"]=term
        t.receive(provider,dict(hook_event_name=kind,session_id=sid,agent_id=aid,
                                agent_type="Worker",prompt="PRIVATE",**kw))

    def pi_session(self,sid="root",parent=None,name="root.jsonl"):
        folder=t.HOME/".pi/agent/sessions/project"
        folder.mkdir(parents=True,exist_ok=True)
        path=folder/name
        header=dict(type="session",version=3,id=sid,timestamp="2026-01-01T00:00:00Z",cwd=str(t.HOME))
        if parent: header["parentSession"]=str(parent)
        path.write_text(json.dumps(header)+"\n")
        return path

    def pi_event(self,kind,path,term="t1",sid="root",**kw):
        os.environ.update(HERDR_ENV="1",HERDR_PANE_ID=term)
        session_root=kw.pop("session_root",path.parent.parent)
        t.receive("pi",dict(hook_event_name=kind,session_id=sid,session_path=str(path),
                            session_root=str(session_root),**kw))

    def pi_record(self,path,aid,status="running",**kw):
        record=dict(id=aid,type=kw.pop("type","general-purpose"),description=kw.pop("description","Check"),
                    status=status,startedAt=kw.pop("startedAt",t.now()),completedAt=kw.pop("completedAt",None),**kw)
        with path.open("a") as f:
            f.write(json.dumps(dict(type="custom",customType="subagents:record",data=record))+"\n")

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
        recent=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertEqual(set(recent),{"x","y"})
        data=t.load(t.EVENTS/"t1.json")
        data["nodes"]["x"]["finishedAt"]=t.now()-t.RETENTION_MS["completed"]-1
        t.save(t.EVENTS/"t1.json",data)
        self.event("UserPromptSubmit",turn_id="new")
        self.assertEqual(list(t.snapshot(["t1"])["t1"]["nodes"]),["y"])

    def test_final_status_retention_windows(self):
        stamp=1_000_000
        nodes={
            "completed":dict(status="completed",finishedAt=stamp-30_001,parentId=None),
            "cancelled":dict(status="cancelled",finishedAt=stamp-30_001,parentId=None),
            "failed":dict(status="failed",finishedAt=stamp-30_001,parentId=None),
        }
        self.assertEqual(set(t.retained_nodes(nodes,stamp)),{"failed"})
        self.assertFalse(t.retained_nodes(nodes,stamp+300_001))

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

    def test_claude_background_shell_and_privacy(self):
        project=t.HOME/".claude/projects/proj"
        project.mkdir(parents=True)
        transcript=project/"root.jsonl"
        transcript.write_text("")
        self.event("SessionStart",provider="claude",transcript_path=str(transcript))
        command="TOKEN=SECRET_VALUE npx next dev -p 3958"
        assistant=dict(type="assistant",timestamp="2026-01-01T00:00:00Z",cwd="/repo",message=dict(content=[dict(type="tool_use",id="tool_1",name="Bash",input=dict(command=command,description="Dev",run_in_background=True))]))
        result=dict(type="user",timestamp="2026-01-01T00:00:01Z",message=dict(content=[dict(type="tool_result",tool_use_id="tool_1",is_error=False)]),toolUseResult=dict(backgroundTaskId="task1"))
        with transcript.open("a") as f:
            f.write(json.dumps(assistant)+"\n"+json.dumps(result)+"\n")
        snap=t.snapshot(["t1"])["t1"]
        item=snap["tasks"]["task1"]
        self.assertEqual(item["status"],"working")
        self.assertNotIn("SECRET_VALUE",json.dumps(snap))
        self.assertNotIn("_command",item)
        self.assertIn("***",t.details("t1","task1")["command"])
        prompt="<task-notification><task-id>task1</task-id><tool-use-id>tool_1</tool-use-id><status>completed</status><summary>Background command completed (exit code 0)</summary></task-notification>"
        notice=dict(type="attachment",attachment=dict(type="queued_command",prompt=prompt,origin=dict(kind="task-notification")))
        with transcript.open("a") as f: f.write(json.dumps(notice)+"\n")
        self.assertEqual(t.snapshot(["t1"])["t1"]["tasks"].get("task1",{}).get("status"),"completed")
        self.assertEqual(t.command_name("curl customer-private-path"),"curl")
        self.assertEqual(t.command_name("npx next dev -p 3958"),"npx next dev -p 3958")
        self.assertEqual(t.command_name("cd /private/worktree && npm run dev -- -p 3100"),"npm run dev")
        self.assertEqual(t.command_cwd("cd /repo/worktree && npm run dev","/repo"),"/repo/worktree")
        self.assertEqual(t.task_name("for i in 1 2; do echo $i; done","Validate loop"),"Validate loop")
        for secret in ("postgresql://user:pass@db/x","curl -u user:pass https://x","curl -H 'Authorization: Basic abc' https://x"):
            self.assertNotIn("pass",t.redact_command(secret))
            self.assertNotIn("Basic abc",t.redact_command(secret))
        start2=dict(type="assistant",message=dict(content=[dict(type="tool_use",id="tool_2",name="Bash",input=dict(command="sleep 30",run_in_background=True))]))
        result2=dict(type="user",message=dict(content=[dict(type="tool_result",tool_use_id="tool_2",is_error=False)]),toolUseResult=dict(backgroundTaskId="task2"))
        stop=dict(type="assistant",message=dict(content=[dict(type="tool_use",id="stop_2",name="TaskStop",input=dict(task_id="task2"))]))
        stopped=dict(type="user",message=dict(content=[dict(type="tool_result",tool_use_id="stop_2",content='{"message":"Successfully stopped task: task2","task_id":"task2","task_type":"local_bash"}')]),toolUseResult=dict(task_id="task2",task_type="local_bash"))
        with transcript.open("a") as f:
            for obj in (start2,result2,stop,stopped): f.write(json.dumps(obj)+"\n")
        self.assertEqual(t.snapshot(["t1"])["t1"]["tasks"]["task2"]["status"],"cancelled")

    def test_codex_direct_shell(self):
        self.event("SessionStart")
        base=t.HOME/".codex"; base.mkdir()
        rollout=base/"rollout.jsonl"
        request=dict(type="response_item",payload=dict(type="function_call",name="exec_command",call_id="call_1",arguments=json.dumps(dict(cmd="npm test",workdir="/repo"))))
        rollout.write_text(json.dumps(request)+"\n")
        db=sqlite3.connect(base/"state_5.sqlite")
        db.executescript("create table threads(id,agent_role,agent_nickname,model,created_at_ms,rollout_path);create table thread_spawn_edges(parent_thread_id,child_thread_id);")
        db.execute("insert into threads values ('root',null,null,null,?,?)",(t.now(),str(rollout))); db.commit(); db.close()
        self.assertEqual(t.snapshot(["t1"])["t1"]["tasks"]["call_1"]["status"],"working")
        done=dict(type="event_msg",payload=dict(type="item_completed",item=dict(type="CommandExecution",id="call_1",command=["/bin/bash","-lc","npm test"],status="completed",exit_code=0,aggregated_output="ok\n")))
        with rollout.open("a") as f: f.write(json.dumps(done)+"\n")
        item=t.snapshot(["t1"])["t1"]["tasks"]["call_1"]
        self.assertEqual(item["status"],"completed")
        self.assertEqual(t.details("t1","call_1")["output"],["ok"])

    def test_pi_managed_shell_snapshot(self):
        root=self.pi_session(); self.pi_event("SessionStart",root)
        folder=t.STATE/"pi-tasks/root"; folder.mkdir(parents=True)
        output=folder/"bgs_test.output"; output.write_text("ready\n")
        (folder/"bgs_test.json").write_text(json.dumps(dict(id="bgs_test",status="completed",startedAt=t.now()-10,finishedAt=t.now(),exitCode=0,cwd="/repo",hasOutput=True,_command="printf ready",_description="Test",_outputPath=str(output))))
        item=t.snapshot(["t1"])["t1"]["tasks"]["bgs_test"]
        self.assertEqual(item["status"],"completed")
        self.assertNotIn("_command",item)
        self.assertEqual(t.details("t1","bgs_test")["output"],["ready"])

    def test_pi_live_foreground_subagent(self):
        root=self.pi_session()
        self.pi_event("SessionStart",root)
        self.pi_event("PiSubagentStart",root,activity_id="pilive_test",tool_call_id="call_test",
                      agent_type="general-purpose",description="Live review",started_at=t.now())
        nodes=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertEqual(nodes["pilive_test"]["status"],"working")
        self.pi_event("PiSubagentStop",root,activity_id="pilive_test",tool_call_id="call_test",
                      agent_id="real_agent",agent_type="general-purpose",activity_status="completed",finished_at=t.now())
        nodes=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertNotIn("pilive_test",nodes)
        self.assertEqual(nodes["real_agent"]["status"],"completed")
        self.assertEqual(nodes["real_agent"]["description"],"Live review")

    def test_pi_lifecycle_and_privacy(self):
        root=self.pi_session()
        self.pi_event("SessionStart",root)
        self.pi_record(root,"worker",result="PRIVATE RESULT",output="PRIVATE OUTPUT")
        child=t.snapshot(["t1"])["t1"]["nodes"]["worker"]
        self.assertEqual(child["status"],"working")
        self.assertEqual(child["name"],"general-purpose")
        self.pi_record(root,"worker",status="steered",completedAt=t.now(),result="PRIVATE RESULT")
        child=t.snapshot(["t1"])["t1"]["nodes"]["worker"]
        self.assertEqual(child["status"],"completed")
        state=(t.EVENTS/"t1.json").read_text()
        self.assertNotIn("PRIVATE RESULT",state)
        self.assertNotIn("PRIVATE OUTPUT",state)

    def test_pi_nested_agents(self):
        root=self.pi_session()
        child=self.pi_session("child",parent=root,name="child.jsonl")
        self.pi_event("SessionStart",root)
        self.pi_record(root,"outer",sessionFile=str(child))
        self.pi_record(child,"inner",type="Explore")
        nodes=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertIsNone(nodes["outer"]["parentId"])
        self.assertEqual(nodes["inner"]["parentId"],"outer")
        self.assertEqual(nodes["inner"]["name"],"Explore")

    def test_pi_keeps_completed_ancestor_of_working_child(self):
        root=self.pi_session()
        child=self.pi_session("child",parent=root,name="child.jsonl")
        self.pi_event("SessionStart",root)
        self.pi_record(root,"outer",status="completed",completedAt=t.now(),sessionFile=str(child))
        self.pi_record(child,"inner")
        self.assertEqual(set(t.snapshot(["t1"])["t1"]["nodes"]),{"outer","inner"})
        self.pi_event("UserPromptSubmit",root,turn_id="next")
        nodes=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertEqual(set(nodes),{"outer","inner"})
        self.assertEqual(nodes["inner"]["parentId"],"outer")

    def test_pi_custom_session_directory(self):
        folder=t.HOME/"custom-sessions/project"
        folder.mkdir(parents=True)
        root=folder/"root.jsonl"
        root.write_text(json.dumps(dict(type="session",version=3,id="root",cwd=str(t.HOME)))+"\n")
        os.environ["PI_CODING_AGENT_SESSION_DIR"]=str(t.HOME/"custom-sessions")
        self.pi_event("SessionStart",root)
        self.pi_record(root,"worker")
        self.assertIn("worker",t.snapshot(["t1"])["t1"]["nodes"])

    def test_pi_allows_reported_session_root_outside_home(self):
        outside=tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        session_root=Path(outside.name)/"sessions"
        folder=session_root/"project"
        folder.mkdir(parents=True)
        root=folder/"root.jsonl"
        root.write_text(json.dumps(dict(type="session",version=3,id="root",cwd=str(t.HOME)))+"\n")
        os.environ["PI_CODING_AGENT_DIR"]=str(Path(outside.name)/"agent")
        self.pi_event("SessionStart",root,session_root=session_root)
        self.pi_record(root,"worker")
        self.assertIn("worker",t.snapshot(["t1"])["t1"]["nodes"])

    def test_pi_rejects_wrong_parent_and_environment(self):
        root=self.pi_session()
        child=self.pi_session("child",parent=t.HOME/"wrong.jsonl",name="child.jsonl")
        os.environ.update(HERDR_ENV="0",HERDR_PANE_ID="t1")
        t.receive("pi",dict(hook_event_name="SessionStart",session_id="root",session_path=str(root)))
        self.assertFalse((t.EVENTS/"t1.json").exists())
        self.pi_event("SessionStart",root)
        self.pi_record(root,"outer",sessionFile=str(child))
        self.pi_record(child,"inner")
        nodes=t.snapshot(["t1"])["t1"]["nodes"]
        self.assertIn("outer",nodes)
        self.assertNotIn("inner",nodes)

    def test_pi_turn_cleanup_and_session_end(self):
        root=self.pi_session()
        self.pi_event("SessionStart",root)
        self.pi_record(root,"done",status="completed",completedAt=t.now())
        self.pi_record(root,"active")
        self.assertEqual(set(t.snapshot(["t1"])["t1"]["nodes"]),{"done","active"})
        self.pi_event("UserPromptSubmit",root,turn_id="next")
        self.assertEqual(set(t.snapshot(["t1"])["t1"]["nodes"]),{"done","active"})
        data=t.load(t.EVENTS/"t1.json")
        data["nodes"]["done"]["finishedAt"]=t.now()-t.RETENTION_MS["completed"]-1
        t.save(t.EVENTS/"t1.json",data)
        self.assertEqual(set(t.snapshot(["t1"])["t1"]["nodes"]),{"active"})
        self.pi_event("SessionEnd",root)
        self.assertNotIn("t1",t.snapshot(["t1"]))


if __name__=="__main__": unittest.main()
