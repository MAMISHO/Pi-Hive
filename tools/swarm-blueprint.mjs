#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');

const DEFAULT_DB = resolve(process.cwd(), 'data/pi-hive.db');

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const val = rest[i + 1];
      if (val && !val.startsWith('--')) {
        opts[key] = val;
        i++;
      } else {
        opts[key] = true;
      }
    }
  }
  return { cmd, opts };
}

function openDb(dbPath) {
  return new sqlite3.Database(dbPath);
}

function dbAll(db, sql, params = []) {
  return new Promise((res, rej) => db.all(sql, params, (err, rows) => (err ? rej(err) : res(rows || []))));
}

function dbGet(db, sql, params = []) {
  return new Promise((res, rej) => db.get(sql, params, (err, row) => (err ? rej(err) : res(row || null))));
}

function dbRun(db, sql, params = []) {
  return new Promise((res, rej) =>
    db.run(sql, params, function (err) {
      if (err) rej(err);
      else res({ changes: this.changes, lastID: this.lastID });
    }),
  );
}

function toBool(v, fallback = null) {
  if (v === null || v === undefined) return fallback;
  return v === true || v === 1 || v === '1';
}

function parseJsonMaybe(v, fallback = null) {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}

function serializeAgent(row) {
  return {
    id: row.id,
    name: row.name,
    nickname: row.nickname ?? null,
    role: row.role,
    color: row.color ?? null,
    coordination_profile: row.coordination_profile ?? 'STANDARD',
    context_mode: row.context_mode ?? 'full',
    thinking_level: row.thinking_level ?? 'low',
    session_policy: row.session_policy ?? 'reuse_in_chain',
    inject_context: toBool(row.inject_context, true),
    memory_enabled: toBool(row.memory_enabled, null),
    allow_inline_code: toBool(row.allow_inline_code, false),
    allow_acp_native_tools: toBool(row.allow_acp_native_tools, false),
    allowed_tools: parseJsonMaybe(row.allowed_tools, null),
    additional_instruction: row.additional_instruction ?? null,
  };
}

function serializeWorkspace(row) {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    active_system_prompt_id: row.active_system_prompt_id ?? null,
    hitl_enabled: toBool(row.hitl_enabled, false),
    memory_enabled: toBool(row.memory_enabled, null),
    sandbox_mode: row.sandbox_mode ?? 'off',
    allowed_paths: parseJsonMaybe(row.allowed_paths, null),
    token_limit_enabled: toBool(row.token_limit_enabled, false),
    max_tokens_per_task: row.max_tokens_per_task ?? null,
    turn_idle_seconds: row.turn_idle_seconds ?? null,
    turn_max_seconds: row.turn_max_seconds ?? null,
    role_bindings: parseJsonMaybe(row.role_bindings, null),
    topology_policy: parseJsonMaybe(row.topology_policy, null),
    workspace_prompt: row.workspace_prompt ?? null,
    custom_chief_prompt: row.custom_chief_prompt ?? null,
  };
}

async function cmdExport(opts) {
  const dbPath = resolve(opts.db || DEFAULT_DB);
  const db = openDb(dbPath);
  try {
    let ws = null;
    if (opts.workspace) {
      ws = await dbGet(db, 'SELECT * FROM workspaces WHERE id = ?', [opts.workspace]);
    } else if (opts.chief) {
      const chief = await dbGet(db, 'SELECT workspace_id FROM agents WHERE id = ?', [opts.chief]);
      if (chief?.workspace_id) {
        ws = await dbGet(db, 'SELECT * FROM workspaces WHERE id = ?', [chief.workspace_id]);
      }
    } else {
      ws = await dbGet(db, 'SELECT * FROM workspaces WHERE is_active = 1 LIMIT 1');
    }

    if (!ws) {
      throw new Error('Workspace not found. Pass --workspace <id> or --chief <id>.');
    }

    const rows = await dbAll(
      db,
      'SELECT * FROM agents WHERE workspace_id = ? AND (is_ephemeral IS NULL OR is_ephemeral = 0) AND archived_at IS NULL',
      [ws.id],
    );

    rows.sort((a, b) => {
      const ra = a.role === 'CHIEF' ? 0 : 1;
      const rb = b.role === 'CHIEF' ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return String(a.id).localeCompare(String(b.id));
    });

    const blueprint = {
      schemaVersion: 1,
      workspace: serializeWorkspace(ws),
      agents: rows.map(serializeAgent),
    };

    const json = JSON.stringify(blueprint, null, 2) + '\n';
    if (opts.out) {
      const outPath = resolve(opts.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, json, 'utf8');
      console.log(`Exported workspace=${ws.id} (${rows.length} agents) -> ${outPath}`);
    } else {
      process.stdout.write(json);
    }
  } finally {
    db.close();
  }
}

async function cmdImport(opts) {
  if (!opts.in) {
    throw new Error('Missing --in <file> for import.');
  }
  const inPath = resolve(opts.in);
  const blueprint = JSON.parse(readFileSync(inPath, 'utf8'));
  if (!blueprint?.workspace?.id || !Array.isArray(blueprint?.agents)) {
    throw new Error('Invalid swarm blueprint JSON: missing workspace.id or agents array.');
  }

  const dbPath = resolve(opts.db || DEFAULT_DB);
  const db = openDb(dbPath);
  try {
    const ws = blueprint.workspace;
    const existingWs = await dbGet(db, 'SELECT id FROM workspaces WHERE id = ?', [ws.id]);
    const wsParams = [
      ws.name,
      ws.path,
      ws.active_system_prompt_id ?? null,
      ws.hitl_enabled ? 1 : 0,
      ws.memory_enabled === null || ws.memory_enabled === undefined ? null : ws.memory_enabled ? 1 : 0,
      ws.sandbox_mode ?? 'off',
      ws.allowed_paths ? JSON.stringify(ws.allowed_paths) : null,
      ws.token_limit_enabled ? 1 : 0,
      ws.max_tokens_per_task ?? null,
      ws.turn_idle_seconds ?? null,
      ws.turn_max_seconds ?? null,
      ws.role_bindings ? JSON.stringify(ws.role_bindings) : null,
      ws.topology_policy ? JSON.stringify(ws.topology_policy) : null,
      ws.workspace_prompt ?? null,
      ws.custom_chief_prompt ?? null,
      ws.id,
    ];

    let wsAction = existingWs ? 'update' : 'insert';
    let inserted = 0;
    let updated = 0;

    if (!opts.dryRun) {
      await dbRun(db, 'BEGIN TRANSACTION');
      try {
        if (existingWs) {
          await dbRun(
            db,
            `UPDATE workspaces SET
              name = ?, path = ?, active_system_prompt_id = ?, hitl_enabled = ?,
              memory_enabled = ?, sandbox_mode = ?, allowed_paths = ?,
              token_limit_enabled = ?, max_tokens_per_task = ?,
              turn_idle_seconds = ?, turn_max_seconds = ?,
              role_bindings = ?, topology_policy = ?,
              workspace_prompt = ?, custom_chief_prompt = ?
            WHERE id = ?`,
            wsParams,
          );
        } else {
          await dbRun(
            db,
            `INSERT INTO workspaces (
              name, path, active_system_prompt_id, hitl_enabled,
              memory_enabled, sandbox_mode, allowed_paths,
              token_limit_enabled, max_tokens_per_task,
              turn_idle_seconds, turn_max_seconds,
              role_bindings, topology_policy,
              workspace_prompt, custom_chief_prompt, id, is_active, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))`,
            wsParams,
          );
        }

        for (const a of blueprint.agents) {
          const existingAgent = await dbGet(db, 'SELECT id FROM agents WHERE id = ?', [a.id]);
          const commonParams = [
            a.name,
            a.nickname ?? null,
            a.role,
            ws.id,
            a.color ?? null,
            a.coordination_profile ?? 'STANDARD',
            a.context_mode ?? 'full',
            a.thinking_level ?? 'low',
            a.session_policy ?? 'reuse_in_chain',
            a.inject_context === false ? 0 : 1,
            a.memory_enabled === null || a.memory_enabled === undefined ? null : a.memory_enabled ? 1 : 0,
            a.allow_inline_code ? 1 : 0,
            a.allow_acp_native_tools ? 1 : 0,
            a.allowed_tools ? JSON.stringify(a.allowed_tools) : null,
            a.additional_instruction ?? null,
            a.id,
          ];

          if (existingAgent) {
            await dbRun(
              db,
              `UPDATE agents SET
                name = ?, nickname = ?, role = ?, workspace_id = ?, color = ?,
                coordination_profile = ?, context_mode = ?, thinking_level = ?,
                session_policy = ?, inject_context = ?, memory_enabled = ?,
                allow_inline_code = ?, allow_acp_native_tools = ?,
                allowed_tools = ?, additional_instruction = ?,
                is_ephemeral = 0, archived_at = NULL
              WHERE id = ?`,
              commonParams,
            );
            updated++;
          } else {
            await dbRun(
              db,
              `INSERT INTO agents (
                name, nickname, role, workspace_id, color,
                coordination_profile, context_mode, thinking_level,
                session_policy, inject_context, memory_enabled,
                allow_inline_code, allow_acp_native_tools,
                allowed_tools, additional_instruction, id,
                status, is_ephemeral
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'IDLE', 0)`,
              commonParams,
            );
            inserted++;
          }
        }
        await dbRun(db, 'COMMIT');
      } catch (err) {
        await dbRun(db, 'ROLLBACK').catch(() => {});
        throw err;
      }
    } else {
      for (const a of blueprint.agents) {
        const existingAgent = await dbGet(db, 'SELECT id FROM agents WHERE id = ?', [a.id]);
        if (existingAgent) updated++;
        else inserted++;
      }
    }

    console.log(
      `${opts.dryRun ? '[DRY-RUN] ' : ''}Imported workspace=${ws.id} (${wsAction}) agents: updated=${updated}, inserted=${inserted}`,
    );
  } finally {
    db.close();
  }
}

const { cmd, opts } = parseArgs(process.argv.slice(2));
if (cmd === 'export') {
  cmdExport(opts).catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
} else if (cmd === 'import') {
  cmdImport(opts).catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
} else {
  console.log('Usage:');
  console.log('  node tools/swarm-blueprint.mjs export [--workspace <id> | --chief <id>] [--out <file>] [--db <dbPath>]');
  console.log('  node tools/swarm-blueprint.mjs import --in <file> [--db <dbPath>] [--dry-run]');
  process.exit(1);
}
