'use strict';
/**
 * lib-notif.cjs — shared harness for the independent notification UX/A11y audit
 * (owner: regression-audit). HTTP seeding + browser helpers + DB assertions.
 * No application code is imported.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  chromium, BASE, API, CREDS, login, newContext, makeBrowser, createSuite,
  assert, assertEq, assertIncludes, shot,
} = require('./lib.cjs');

const DB = process.env.E2E_DB || 'fieldmark_regression';
const PREFIX = process.env.NOTIF_PREFIX || ('RUX-' + Date.now().toString(36).slice(-6) + '-');
const tokens = {};
const users = {};

function psql(sql, db = DB) {
  return execFileSync('psql', ['-X', '-q', '-t', '-A', '-F', '|', db, '-c', sql], { encoding: 'utf8', timeout: 30000 }).trim();
}
function q(v) { return "'" + String(v).replace(/'/g, "''") + "'"; }

async function apiLogin(role) {
  const [email, password] = CREDS[role];
  const res = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const body = await res.json();
  if (!res.ok) throw new Error('api login failed for ' + role + ': ' + res.status);
  tokens[role] = body.accessToken;
  users[role] = body.user;
  return body;
}
async function api(p, { method = 'GET', role = 'ADMIN', body, token, expect } = {}) {
  const headers = {};
  const t = token || tokens[role];
  if (t) headers.Authorization = 'Bearer ' + t;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* ignore */ }
  if (expect && res.status !== expect) throw new Error('API ' + method + ' ' + p + ' expected ' + expect + ', got ' + res.status + ': ' + JSON.stringify(json).slice(0, 300));
  return { status: res.status, ok: res.ok, body: json, headers: res.headers };
}
async function ensureLogins() {
  for (const role of Object.keys(CREDS)) {
    if (!tokens[role]) await apiLogin(role);
  }
  return tokens;
}
const userId = (role) => (users[role] || {}).id;
const title = (tag) => PREFIX + tag;
async function createNotification(opts = {}) {
  const body = {
    user_id: opts.userId || userId(opts.to || 'EMPLOYEE'),
    type: opts.type || 'SYSTEM',
    title: opts.title || title('n'),
    message: opts.message !== undefined ? opts.message : 'Audit fixture message',
    priority: opts.priority || 'NORMAL',
  };
  if (opts.actionUrl !== undefined) body.action_url = opts.actionUrl;
  return api('/api/notifications', { method: 'POST', body });
}
async function seedMany(to, n, tag) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const r = await createNotification({ to, title: title(tag + '-' + String(i).padStart(2, '0')), type: i % 3 === 0 ? 'LEAVE' : (i % 3 === 1 ? 'SYSTEM' : 'ANNOUNCEMENT') });
    if (r.status === 201) ids.push(r.body.data.id);
  }
  return ids;
}
function cleanupPrefix() {
  try { psql("delete from notifications where title like " + q(PREFIX + '%')); } catch (e) { console.error('cleanup failed', e.message); }
}
async function waitFor(fn, { timeout = 10000, interval = 120, label = 'condition' } = {}) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; last = v; } catch (e) { last = e && e.message; }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error('waitFor timeout ' + timeout + 'ms (' + label + '), last=' + JSON.stringify(last).slice(0, 300));
}
async function dbRowByTitle(tag) {
  const rows = psql("select id, is_read, coalesce(read_at::text,''), priority, user_id from notifications where title like " + q(PREFIX + tag + '%') + ' order by created desc limit 1');
  if (!rows) return null;
  const [id, isRead, readAt, priority, userId] = rows.split('|');
  return { id, is_read: isRead === 't', read_at: readAt, priority, user_id: userId };
}
async function dbCountByTitle(tag) {
  return Number(psql("select count(*) from notifications where title like " + q(PREFIX + tag + '%')));
}
async function unreadCount(role) {
  const r = await api('/api/notifications/unread-count', { role });
  return r.body && r.body.count;
}
async function resetPrefs(role) {
  return api('/api/notifications/preferences', { method: 'PUT', role, body: { mutedTypes: [], quietHours: null, toasts: true } });
}
async function getPrefs(role) {
  const r = await api('/api/notifications/preferences', { role });
  return r.body && r.body.prefs;
}
async function setPrefs(role, prefs) {
  return api('/api/notifications/preferences', { method: 'PUT', role, body: prefs });
}
async function appConfirmVisible(page) {
  // appConfirm renders a dialog; match by its title/message text.
  return page.locator('[role=dialog]').filter({ hasText: /Delete|delete/ }).last();
}
module.exports = {
  chromium, BASE, API, CREDS, DB, PREFIX, tokens, users, psql, q, apiLogin, api, ensureLogins,
  userId, title, createNotification, seedMany, cleanupPrefix, waitFor, dbRowByTitle,
  dbCountByTitle, unreadCount, resetPrefs, getPrefs, setPrefs, appConfirmVisible,
  makeBrowser, newContext, login, createSuite, assert, assertEq, assertIncludes, shot,
};
