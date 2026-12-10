# Completion Report Format (v3.2)

Print this block **once**, at the end of a completed command (`/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-plan`, `/bap-spec`, `/bap-amend`, `/bap-schema`, `/bap-review`, `/bap-preview`, `/bap-decide`, `/bap-unlock`, `/bap-ship`, `/bap-boot`, `/bap-diagnose`, `/bap-check`, `/bap-start`, `/bap-pause`). Do not print it after ordinary chat replies. Keep each line to one sentence. Write it in Vietnamese.

```text
Đã làm: <what changed, with evidence: task numbers, commit hash, checks passed e.g. "test 42/42 đạt">
Xem trong app: <where and how Bắp Đại Ca can see it: URL/screen + action + expected result; copy the task's "How to see"; write "không có thay đổi nhìn thấy được" if none>
Model đã dùng: <copy verbatim the output of: python .hooks/kit.py log --summary>
Tồn đọng: <open issues, Rule 2B count if > 0, questions; or "không">
Tiếp: <exact next command>   (tự chạy <Model> · <effort>)
```

Rules:
- "Model đã dùng" is never written from memory: run `python .hooks/kit.py log --summary` right before the report and copy its one line. It is computed from the hook log, so it shows what actually ran, including a switch Claude Code did not confirm.
- The model shown after "Tiếp" comes from `.agent/kit_config.json → commands.<name>`. Do not guess it.
- Never recommend a manual `/model` switch for a kit command: the command switches by itself.
- If Rule 2B is active, "Tiếp" must be: `Bắp Đại Ca đọc báo cáo lỗi ở trên, rồi gõ /bap-unlock <lý do> nếu đồng ý điều tra sâu`.
