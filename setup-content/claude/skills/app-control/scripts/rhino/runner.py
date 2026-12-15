#! python3
# -*- coding: utf-8 -*-
# Runs one job inside Rhino for rhino.mjs and writes { ok, result, stdout, error } as UTF-8 JSON.
# The job's print() output and a top-level `result` variable come back to the caller.
import io
import json
import os
import sys
import traceback

SOURCE = __SOURCE__
ANSWER = __ANSWER__

captured = io.StringIO()
previous = sys.stdout
sys.stdout = captured
answer = {"ok": True}
scope = {"__name__": "__main__", "__file__": SOURCE}
try:
    with open(SOURCE, encoding="utf-8") as job:
        exec(compile(job.read(), SOURCE, "exec"), scope)
    answer["result"] = scope.get("result")
except BaseException:
    answer["ok"] = False
    answer["error"] = traceback.format_exc()
finally:
    sys.stdout = previous
answer["stdout"] = captured.getvalue()
with open(ANSWER + ".part", "w", encoding="utf-8") as file:
    json.dump(answer, file, ensure_ascii=False, default=str)
os.replace(ANSWER + ".part", ANSWER)
