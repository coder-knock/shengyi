import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeDiagEntry, appendDiagEntry, summarizeDiag, buildDiagReport, maskDiagSecrets, DIAG_MAX
} from '../extension/lib/diag.js';

test('诊断日志：规范化、去敏与环形上限', () => {
  const entry = normalizeDiagEntry({
    level: 'error',
    source: 'offscreen',
    event: 'tts_fetch_failed',
    message: '请求失败 sk-abcdefghijklmnop123456',
    data: { token: 'ntn_abcdefghijklmnopqrstuvwxyz', note: 'Bearer abcdefghijklmnop' }
  });
  assert.equal(entry.level, 'error');
  assert.ok(entry.t > 0);
  assert.match(entry.message, /sk-\*\*\*/);
  assert.doesNotMatch(JSON.stringify(entry), /sk-abcdefghijklmnop123456|ntn_abcdefghijklmnopqrstuvwxyz|Bearer abcdefghijklmnop/);
  // 非法输入与缺省字段
  assert.equal(normalizeDiagEntry(null), null);
  assert.equal(normalizeDiagEntry({}).level, 'info');
  assert.equal(normalizeDiagEntry({ source: 'x' }).event, 'event');
  // 超长消息被截断
  const long = normalizeDiagEntry({ message: 'a'.repeat(2000) });
  assert.ok(long.message.length <= 260);
  // 环形上限：只保留最新 DIAG_MAX 条
  let list = [];
  for (let i = 0; i < DIAG_MAX + 5; i += 1) {
    list = appendDiagEntry(list, { t: i, level: 'info', event: 'tick', message: String(i) });
  }
  assert.equal(list.length, DIAG_MAX);
  assert.equal(list[0].message, '5');
  assert.equal(list[list.length - 1].message, String(DIAG_MAX + 4));
  // 不修改入参
  assert.equal(appendDiagEntry(null, { event: 'one' }).length, 1);
});

test('诊断日志：汇总与导出报告结构（屏蔽密钥）', () => {
  const entries = [
    { t: 10, level: 'info', source: 'page', event: 'session_start', message: 'ok' },
    { t: 20, level: 'warn', source: 'page', event: 'player_op_failed', message: 'no response' },
    { t: 30, level: 'error', source: 'offscreen', event: 'audio_paused_drift', message: 'paused' }
  ];
  const summary = summarizeDiag(entries);
  assert.equal(summary.total, 3);
  assert.equal(summary.errors, 1);
  assert.equal(summary.warns, 1);
  assert.equal(summary.lastAt, 30);
  assert.equal(summary.lastError.event, 'audio_paused_drift');
  const report = buildDiagReport({
    entries,
    meta: { version: '1.2.10', apiKey: 'sk-abcdefghijklmnop123456', note: 'ok' }
  });
  assert.equal(report.app, 'shengyi');
  assert.equal(report.summary.total, 3);
  assert.equal(report.entries.length, 3);
  assert.ok(report.generatedAt);
  assert.equal(report.meta.note, 'ok');
  assert.doesNotMatch(JSON.stringify(report), /sk-abcdefghijklmnop123456/);
  assert.equal(maskDiagSecrets('token ghp_abcdefghijklmnopqrstuvwxyz012345'), 'token ghp_***');
});
