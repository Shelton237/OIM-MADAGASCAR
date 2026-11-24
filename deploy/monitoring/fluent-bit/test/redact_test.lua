-- Tests of redact.lua (Lua 5.1 / LuaJIT / 5.3). Synthetic values only.
-- Run from the repository root:
--   LOG_CONTAINERS_DIR=deploy/monitoring/fluent-bit/test/containers/ LOG_PROJECTS=mdp \
--     lua5.1 deploy/monitoring/fluent-bit/test/redact_test.lua
local here = string.match(arg and arg[0] or "", "^(.*)/[^/]+$") or "."
dofile(here .. "/../redact.lua")

local failures = 0
local function check(name, cond)
  if cond then
    print("ok   " .. name)
  else
    failures = failures + 1
    print("FAIL " .. name)
  end
end

local function contains(s, part) return type(s) == "string" and string.find(s, part, 1, true) ~= nil end

local function serialise(v)
  if type(v) ~= "table" then return tostring(v) end
  local parts = {}
  for k, x in pairs(v) do parts[#parts + 1] = tostring(k) .. "=" .. serialise(x) end
  table.sort(parts)
  return "{" .. table.concat(parts, ",") .. "}"
end

local MDP_ID = string.rep("a", 64)
local OTHER_ID = string.rep("b", 64)
local MISSING_ID = string.rep("c", 64)

-- select_container -------------------------------------------------------------------------------------------------
local code, _, rec = select_container("docker.x", 0, {
  file = "/var/lib/docker/containers/" .. MDP_ID .. "/" .. MDP_ID .. "-json.log", log = "hello\n", stream = "stdout" })
check("mdp container kept", code == 1)
check("project added", rec.project == "mdp")
check("service added", rec.service == "worker")
check("container name added", rec.container == "mdp-worker-1")
check("file path removed", rec.file == nil)

code = select_container("docker.x", 0, { file = "/var/lib/docker/containers/" .. OTHER_ID .. "/" .. OTHER_ID .. "-json.log", log = "x" })
check("container of another application dropped", code == -1)
code = select_container("docker.x", 0, { file = "/var/lib/docker/containers/" .. MISSING_ID .. "/x-json.log", log = "x" })
check("unknown container dropped", code == -1)
code = select_container("docker.x", 0, { log = "x" })
check("record without file dropped", code == -1)

-- redact -------------------------------------------------------------------------------------------------------------
local secret = "synthetic-Secret-Value-123"
code, _, rec = redact("docker.x", 0, {
  project = "mdp", service = "worker", container = "mdp-worker-1", stream = "stdout", level = "warn",
  msg = "heartbeat ping failed",
  password = secret,
  KOBO_API_TOKEN = secret,
  headers = { Authorization = "Bearer " .. secret, Cookie = "mdp_session=" .. secret, accept = "text/html" },
  payload = { name = "Synthetic Person", phone = "000" },
  rawBody = "{...}",
  err = "fetch https://user:" .. secret .. "@kobo.example.org/api failed",
  url = "https://hc-ping.com/00000000-1111-2222-3333-444444444444/fail",
  note = "login of synthetic.user@example.org rejected; token=" .. secret .. "&page=2",
  jwt = "value eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl end",
  basic = "Authorization: Basic c3ludGhldGljOnNlY3JldA==",
  status = 503,
  long = string.rep("x", 5000),
})
local all = serialise(rec)
check("record modified", code == 1)
check("no secret left anywhere", not contains(all, secret))
check("password field redacted", rec.password == "[REDACTED]")
check("token field redacted (upper case name)", rec.KOBO_API_TOKEN == "[REDACTED]")
check("nested Authorization redacted", rec.headers.Authorization == "[REDACTED]")
check("nested Cookie redacted", rec.headers.Cookie == "[REDACTED]")
check("harmless nested field kept", rec.headers.accept == "text/html")
check("payload removed", rec.payload == "[REDACTED]")
check("raw body removed", rec.rawBody == "[REDACTED]")
check("URL credentials masked", contains(rec.err, "https://[REDACTED]@kobo.example.org/api"))
check("healthchecks identifier masked", rec.url == "https://hc-ping.com/[REDACTED]")
check("e-mail masked", contains(rec.note, "[EMAIL]") and not contains(rec.note, "synthetic.user"))
check("token=value masked, rest kept", contains(rec.note, "token=[REDACTED]&page=2"))
check("JWT masked", rec.jwt == "value [REDACTED] end")
check("basic credentials masked", not contains(rec.basic, "c3ludGhldGljOnNlY3JldA"))
check("numbers kept", rec.status == 503)
check("pipeline fields kept", rec.service == "worker" and rec.level == "warn" and rec.stream == "stdout")
check("long value truncated", string.len(rec.long) < 2100 and contains(rec.long, "[TRUNCATED]"))
check("msg moved to message", rec.message == "heartbeat ping failed" and rec.msg == nil)

code, _, rec = redact("docker.x", 0, { service = "web", log = "plain text line password=" .. secret .. "\n" })
check("raw line moved to message", contains(rec.message, "plain text line") and rec.log == nil)
check("raw line secret masked", not contains(rec.message, secret))
check("trailing newline removed", string.sub(rec.message, -1) ~= "\n")

code, _, rec = redact("docker.x", 0, { service = "web" })
check("empty record gets a message", rec.message == "-")

if failures > 0 then
  print(failures .. " failure(s)")
  os.exit(1)
end
print("all redaction tests passed")
