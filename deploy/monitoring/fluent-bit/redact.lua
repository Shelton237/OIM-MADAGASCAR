-- Fluent Bit filters of the MDP log pipeline (fluent-bit.conf). Lua 5.1 / LuaJIT compatible.
--
-- select_container: keeps only the containers of the Compose projects listed in LOG_PROJECTS (the host is shared with
--   other applications), and adds project, service and container names read from the container's config.v2.json.
-- redact: removes or masks anything that may be a secret or a personal payload before storage (R-NF-10, R-NF-15):
--   * fields whose name looks sensitive (password, token, secret, authorization, cookie, api key, payload, body...)
--     are replaced by "[REDACTED]", at any depth;
--   * inside text: bearer/basic credentials, key=value secrets, credentials in URLs, JWTs, healthchecks.io ping
--     identifiers and e-mail addresses are masked;
--   * long values are truncated (LOG_MAX_FIELD_LENGTH, default 2048 characters).
--   The main text is stored in "message" (msg of the JSON logs of web/worker, or the raw line).

-- LOG_CONTAINERS_DIR is only changed by the tests (test/redact_test.lua).
local CONTAINERS_DIR = os.getenv("LOG_CONTAINERS_DIR") or "/var/lib/docker/containers/"
local REDACTED = "[REDACTED]"
local MAX_LEN = tonumber(os.getenv("LOG_MAX_FIELD_LENGTH") or "") or 2048
local MAX_DEPTH = 8

local projects = {}
for p in string.gmatch(os.getenv("LOG_PROJECTS") or "mdp", "[^,%s]+") do
  projects[p] = true
end

-- container id -> { project = ..., service = ..., name = ... } or false (not collected)
local cache = {}

local function read_file(path)
  local f = io.open(path, "r")
  if not f then return nil end
  local content = f:read("*a")
  f:close()
  return content
end

local function json_string(content, key)
  -- Simple extraction of "key":"value" from Docker's config.v2.json (keys and values without escaped quotes).
  local pattern = '"' .. string.gsub(key, "([%.%-])", "%%%1") .. '"%s*:%s*"([^"]*)"'
  return string.match(content, pattern)
end

local function container_info(id)
  local cached = cache[id]
  if cached ~= nil then return cached end
  local content = read_file(CONTAINERS_DIR .. id .. "/config.v2.json")
  if not content then return nil end -- not cached: the file may appear a moment later
  local project = json_string(content, "com.docker.compose.project")
  local info = false
  if project and projects[project] then
    local name = json_string(content, "Name") or id
    info = {
      project = project,
      service = json_string(content, "com.docker.compose.service") or "unknown",
      container = string.gsub(name, "^/", ""),
    }
  end
  cache[id] = info
  return info
end

function select_container(tag, timestamp, record)
  local file = record["file"]
  local id = file and string.match(file, "/containers/(%x+)/")
  if not id then return -1, timestamp, record end
  local info = container_info(id)
  if not info then return -1, timestamp, record end
  record["file"] = nil
  record["project"] = info.project
  record["service"] = info.service
  record["container"] = info.container
  return 1, timestamp, record
end

-- Case-insensitive Lua pattern for a plain lower-case word ("token" -> "[tT][oO][kK][eE][nN]").
local function ci(word)
  return (string.gsub(word, "%a", function(c)
    return "[" .. string.lower(c) .. string.upper(c) .. "]"
  end))
end

local SENSITIVE_KEY_PARTS = {
  "password", "passwd", "pwd", "secret", "token", "authorization", "cookie", "apikey", "api_key", "api-key",
  "credential", "private_key", "privatekey", "payload", "body", "raw", "signature", "session",
}

local function sensitive_key(key)
  local k = string.lower(tostring(key))
  for _, part in ipairs(SENSITIVE_KEY_PARTS) do
    if string.find(k, part, 1, true) then return true end
  end
  return false
end

local SECRET_WORDS = { "password", "passwd", "pwd", "secret", "token", "access_token", "refresh_token", "api_key",
  "apikey", "key", "session", "sessionid", "sig", "signature" }

local function scrub(s)
  -- Authorization schemes.
  s = string.gsub(s, "(" .. ci("bearer") .. "%s+)[%w%-%._~%+/=]+", "%1" .. REDACTED)
  s = string.gsub(s, "(" .. ci("basic") .. "%s+)[%w%+/=]+", "%1" .. REDACTED)
  -- key=value or key: value, in query strings, form bodies, headers and JSON-like text.
  for _, w in ipairs(SECRET_WORDS) do
    local p = ci(w)
    s = string.gsub(s, "([%?&;,%s{\"']" .. p .. "[\"']?%s*[=:]%s*[\"']?)[^&;,%s\"'}]+", "%1" .. REDACTED)
    s = string.gsub(s, "^(" .. p .. "[\"']?%s*[=:]%s*[\"']?)[^&;,%s\"'}]+", "%1" .. REDACTED)
  end
  -- Credentials in URLs (scheme://user:password@host).
  s = string.gsub(s, "(%a[%w%+%.%-]*://)[^/%s:@]+:[^/%s@]+@", "%1" .. REDACTED .. "@")
  -- JSON Web Tokens.
  s = string.gsub(s, "eyJ[%w_%-]+%.[%w_%-]+%.[%w_%-]+", REDACTED)
  -- healthchecks.io ping URLs: the path is the check's secret identifier.
  s = string.gsub(s, "(hc%-ping%.com/)[%w%-_/]+", "%1" .. REDACTED)
  -- E-mail addresses (personal data).
  s = string.gsub(s, "[%w%.%_%%%+%-]+@[%w%-]+%.[%w%.%-]+", "[EMAIL]")
  if string.len(s) > MAX_LEN then
    s = string.sub(s, 1, MAX_LEN) .. "...[TRUNCATED]"
  end
  return s
end

local function clean(value, depth)
  local t = type(value)
  if t == "string" then return scrub(value) end
  if t ~= "table" then return value end
  if depth >= MAX_DEPTH then return "[DEPTH LIMIT]" end
  local out = {}
  for k, v in pairs(value) do
    if type(k) == "string" and sensitive_key(k) then
      out[k] = REDACTED
    else
      out[k] = clean(v, depth + 1)
    end
  end
  return out
end

-- Fields set by the pipeline itself: never treated as sensitive.
local PIPELINE_FIELDS = { project = true, service = true, container = true, stream = true, level = true, time = true }

function redact(tag, timestamp, record)
  local out = {}
  for k, v in pairs(record) do
    if PIPELINE_FIELDS[k] then
      out[k] = v
    elseif type(k) == "string" and sensitive_key(k) then
      out[k] = REDACTED
    else
      out[k] = clean(v, 1)
    end
  end
  -- One message field for VictoriaLogs (_msg_field=message).
  local message = out["msg"] or out["message"] or out["log"]
  if type(message) == "string" then
    message = string.gsub(message, "%s+$", "")
  end
  if message == nil or message == "" then message = "-" end
  out["message"] = message
  out["msg"] = nil
  out["log"] = nil
  return 1, timestamp, out
end
