export interface Migration {
  version: number
  name: string
  sql: string
}

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  aspect TEXT NOT NULL DEFAULT '16:9',
  fps INTEGER NOT NULL DEFAULT 24,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS script_doc (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  src_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  structured TEXT,
  FOREIGN KEY (project_id) REFERENCES project(id)
);

CREATE TABLE IF NOT EXISTS segment (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  no INTEGER NOT NULL,
  requested_sec REAL,
  frames INTEGER,
  actual_sec REAL,
  lead_in_sec REAL DEFAULT 0.5,
  tail_out_sec REAL DEFAULT 0.5,
  content_sec REAL,
  scene TEXT,
  cast TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  current_version INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, no),
  FOREIGN KEY (project_id) REFERENCES project(id)
);

CREATE TABLE IF NOT EXISTS shot (
  id TEXT PRIMARY KEY,
  segment_id TEXT NOT NULL,
  no INTEGER NOT NULL,
  dur_sec REAL NOT NULL,
  size TEXT,
  camera TEXT,
  visual TEXT NOT NULL,
  line TEXT,
  speaker TEXT,
  sound TEXT,
  FOREIGN KEY (segment_id) REFERENCES segment(id)
);

CREATE TABLE IF NOT EXISTS prompt_rev (
  id TEXT PRIMARY KEY,
  segment_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  text TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  style_id TEXT NOT NULL,
  style_version TEXT,
  diff_from_prev TEXT,
  created_by TEXT NOT NULL,
  UNIQUE (segment_id, rev),
  FOREIGN KEY (segment_id) REFERENCES segment(id)
);

CREATE TABLE IF NOT EXISTS asset (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases TEXT,
  images TEXT,
  features TEXT,
  status TEXT NOT NULL DEFAULT 'missing',
  FOREIGN KEY (project_id) REFERENCES project(id)
);

CREATE TABLE IF NOT EXISTS generation (
  id TEXT PRIMARY KEY,
  segment_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  provider TEXT NOT NULL,
  workflow_profile_id TEXT,
  request TEXT,
  file TEXT,
  cost TEXT,
  elapsed_ms INTEGER,
  state TEXT NOT NULL,
  error_code TEXT,
  UNIQUE (segment_id, version),
  FOREIGN KEY (segment_id) REFERENCES segment(id)
);

CREATE TABLE IF NOT EXISTS approval (
  id TEXT PRIMARY KEY,
  segment_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL,
  FOREIGN KEY (segment_id) REFERENCES segment(id)
);

CREATE TABLE IF NOT EXISTS grant (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  budget_cap REAL,
  budget_used REAL NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS batch (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  range TEXT,
  state TEXT NOT NULL,
  estimated_cost TEXT,
  started_at TEXT,
  ended_at TEXT,
  FOREIGN KEY (project_id) REFERENCES project(id)
);

CREATE TABLE IF NOT EXISTS qc_finding (
  id TEXT PRIMARY KEY,
  segment_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL,
  at_sec REAL,
  detail TEXT NOT NULL,
  evidence TEXT,
  FOREIGN KEY (segment_id) REFERENCES segment(id)
);

CREATE TABLE IF NOT EXISTS workflow_profile (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  source_graph TEXT,
  needed_slots TEXT,
  slot_policy TEXT NOT NULL DEFAULT 'derive',
  mapping TEXT,
  capability TEXT,
  derived TEXT,
  audit TEXT,
  verified_at TEXT
);

CREATE TABLE IF NOT EXISTS voice_profile (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 99,
  is_lead INTEGER NOT NULL DEFAULT 0,
  sample_path TEXT,
  duration_s REAL,
  source TEXT,
  notes TEXT,
  FOREIGN KEY (project_id) REFERENCES project(id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  payload TEXT,
  cost TEXT
);

CREATE TABLE IF NOT EXISTS setting (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_segment_project ON segment(project_id, no);
CREATE INDEX IF NOT EXISTS idx_shot_segment ON shot(segment_id, no);
CREATE INDEX IF NOT EXISTS idx_asset_project ON asset(project_id, name);
CREATE INDEX IF NOT EXISTS idx_generation_segment ON generation(segment_id, version);
CREATE INDEX IF NOT EXISTS idx_qc_segment ON qc_finding(segment_id, version);
CREATE INDEX IF NOT EXISTS idx_voice_project ON voice_profile(project_id, character_id);
`

const ERROR_MSG_SQL = `
ALTER TABLE generation ADD COLUMN error_message TEXT;
`

const CHARACTER_SQL = `
CREATE TABLE IF NOT EXISTS character (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases TEXT,
  importance TEXT NOT NULL DEFAULT 'support',
  notes TEXT,
  UNIQUE (project_id, name),
  FOREIGN KEY (project_id) REFERENCES project(id)
);
`

const USAGE_SQL = `
CREATE TABLE IF NOT EXISTS usage_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_amount REAL NOT NULL DEFAULT 0,
  cost_unit TEXT,
  ref_id TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_at ON usage_log(at);
CREATE INDEX IF NOT EXISTS idx_usage_kind ON usage_log(kind);
`

const CHARACTER_APPEARANCE_SQL = `
ALTER TABLE character ADD COLUMN appearance TEXT;
`

/**
 * 旁白：每个项目固定一条，只给音色、不出人设图。
 * narrator_use_lead = 「旁白使用主角音色」开关；部分唯一索引兜住“每项目一条”。
 */
const CHARACTER_NARRATOR_SQL = `
ALTER TABLE character ADD COLUMN is_narrator INTEGER NOT NULL DEFAULT 0;
ALTER TABLE character ADD COLUMN narrator_use_lead INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS ux_character_narrator ON character(project_id) WHERE is_narrator = 1;
`

/**
 * 分镜台词的分类：dialogue 开口对白 / vo 旁白 / inner 心声 / action 动作。
 * 旧项目没这一列时按说话人与文本兜底判断（见 core/dialogue.ts）。
 */
const SHOT_LINE_KIND_SQL = `
ALTER TABLE shot ADD COLUMN line_kind TEXT;
`

/**
 * 提示词档位 + 文戏/武戏：
 * - project.prompt_level 项目默认档位；
 * - segment.prompt_level 段级覆盖（NULL = 跟随项目默认）；
 * - segment.genre 剧情类型，分镜生成后由 LLM 一次性评估。
 */
const PROMPT_LEVEL_GENRE_SQL = `
ALTER TABLE project ADD COLUMN prompt_level TEXT NOT NULL DEFAULT 'simple';
ALTER TABLE segment ADD COLUMN prompt_level TEXT;
ALTER TABLE segment ADD COLUMN genre TEXT NOT NULL DEFAULT 'drama';
`

/**
 * 重跑反馈：每次「重跑/重新生成」都留一条，供以后蒸馏武戏规则。
 * accepted = 1 表示采纳了 AI 改写的提示词；直接重抽记 0。
 */
const RERUN_FEEDBACK_SQL = `
CREATE TABLE IF NOT EXISTS rerun_feedback (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  segment_no INTEGER NOT NULL,
  shot_no INTEGER,
  at_sec REAL,
  genre TEXT NOT NULL,
  prompt_level TEXT NOT NULL,
  issue TEXT NOT NULL,
  desired TEXT,
  prompt_before TEXT NOT NULL,
  prompt_after TEXT NOT NULL,
  diff TEXT,
  accepted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES project(id)
);
CREATE INDEX IF NOT EXISTS idx_rerun_feedback_project ON rerun_feedback(project_id, segment_no);
`

/**
 * 音色设计（v9）：
 * - voice_profile 补音色设计来源（provider / voice_id / 设计提示词 / 试听文本 / 激活时间）；
 * - voice_design_candidate 存每次 design 的候选（trial_audio 落盘路径 + 状态机）；
 * - character 存抽取生成的六维音色提示词与试听文本。
 */
const VOICE_DESIGN_SQL = `
ALTER TABLE voice_profile ADD COLUMN provider TEXT;
ALTER TABLE voice_profile ADD COLUMN voice_id TEXT;
ALTER TABLE voice_profile ADD COLUMN design_prompt TEXT;
ALTER TABLE voice_profile ADD COLUMN preview_text TEXT;
ALTER TABLE voice_profile ADD COLUMN activated_at TEXT;

CREATE TABLE IF NOT EXISTS voice_design_candidate (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  character_id  TEXT NOT NULL,
  prompt        TEXT NOT NULL,
  preview_text  TEXT NOT NULL,
  voice_id      TEXT NOT NULL,
  trial_path    TEXT,
  duration_s    REAL,
  status        TEXT NOT NULL DEFAULT 'candidate',
  activated_at  TEXT,
  created_at    TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES project(id)
);
CREATE INDEX IF NOT EXISTS idx_vdc_project ON voice_design_candidate(project_id, character_id, status);

ALTER TABLE character ADD COLUMN voice_prompt TEXT;
ALTER TABLE character ADD COLUMN voice_preview TEXT;
`

/**
 * 多集（v10）：一部剧 = 一个 project，下挂多集 episode。
 * - episode 是集级数据（原始剧本、分镜、生成、审批）的归属单位；
 * - script_doc / segment / generation / approval 增加 episode_id；
 * - 旧数据回填：每个项目建一条「第 1 集」，现有剧本/段落/生成/审批都指向它；
 * - 角色库 / 资产库 / 音色库 / 工作流档案仍然全剧共享，不加 episode_id；
 * - 提示词表是 prompt_rev（挂在 segment 上），通过 segment 天然归属到集，不单独加列。
 */
const EPISODE_SQL = `
CREATE TABLE IF NOT EXISTS episode (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  no INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  source_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, no),
  FOREIGN KEY (project_id) REFERENCES project(id)
);
CREATE INDEX IF NOT EXISTS idx_episode_project ON episode(project_id, no);

ALTER TABLE script_doc ADD COLUMN episode_id TEXT REFERENCES episode(id);
ALTER TABLE segment ADD COLUMN episode_id TEXT REFERENCES episode(id);
ALTER TABLE generation ADD COLUMN episode_id TEXT REFERENCES episode(id);
ALTER TABLE approval ADD COLUMN episode_id TEXT REFERENCES episode(id);

INSERT INTO episode (id, project_id, no, title, status, source_path, created_at, updated_at)
SELECT lower(hex(randomblob(16))), p.id, 1, '第 1 集', 'pending', NULL,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM project p
WHERE NOT EXISTS (SELECT 1 FROM episode e WHERE e.project_id = p.id);

UPDATE script_doc
SET episode_id = (SELECT e.id FROM episode e WHERE e.project_id = script_doc.project_id ORDER BY e.no LIMIT 1)
WHERE episode_id IS NULL;

UPDATE segment
SET episode_id = (SELECT e.id FROM episode e WHERE e.project_id = segment.project_id ORDER BY e.no LIMIT 1)
WHERE episode_id IS NULL;

UPDATE generation
SET episode_id = (SELECT s.episode_id FROM segment s WHERE s.id = generation.segment_id)
WHERE episode_id IS NULL;

UPDATE approval
SET episode_id = (SELECT s.episode_id FROM segment s WHERE s.id = approval.segment_id)
WHERE episode_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_script_doc_episode ON script_doc(episode_id);
CREATE INDEX IF NOT EXISTS idx_segment_episode ON segment(episode_id, no);
CREATE INDEX IF NOT EXISTS idx_generation_episode ON generation(episode_id, version);
CREATE INDEX IF NOT EXISTS idx_approval_episode ON approval(episode_id);
`

export const MIGRATIONS: Migration[] = [
  { version: 1, name: 'init', sql: INIT_SQL },
  { version: 2, name: 'usage_log', sql: USAGE_SQL },
  { version: 3, name: 'generation_error_message', sql: ERROR_MSG_SQL },
  { version: 4, name: 'character_library', sql: CHARACTER_SQL },
  { version: 5, name: 'character_appearance', sql: CHARACTER_APPEARANCE_SQL },
  { version: 6, name: 'character_narrator', sql: CHARACTER_NARRATOR_SQL },
  { version: 7, name: 'shot_line_kind', sql: SHOT_LINE_KIND_SQL },
  { version: 8, name: 'prompt_level_genre_rerun_feedback', sql: PROMPT_LEVEL_GENRE_SQL + RERUN_FEEDBACK_SQL },
  { version: 9, name: 'voice_design', sql: VOICE_DESIGN_SQL },
  { version: 10, name: 'episode', sql: EPISODE_SQL }
]
