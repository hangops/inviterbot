'use strict';

const {Buffer} = require('node:buffer');

/**
 * Where the shared invite link comes from, and whether invites are paused.
 *
 * The link can be set two ways:
 *   - `secret`: a Secret Manager secret, e.g.
 *     `projects/my-project/secrets/inviterbot-invite-url`. Its latest version
 *     is read at runtime and cached for `ttl` ms, so an admin can change the
 *     link (or pause invites) by adding a version, with no redeploy.
 *   - `url`: a fixed link, e.g. from SLACK_INVITE_URL.
 *
 * A value of `paused`, an empty value, or anything that is not a Slack join
 * link pauses invites.
 */

const noop = () => undefined;
const PAUSED_WORD = 'paused';
const JOIN_LINK = /^https:\/\/join\.slack\.com\/t\/[\w-]+\/shared_invite\/[\w-]+\/?$/;
const METADATA_TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const SECRET_MANAGER = 'https://secretmanager.googleapis.com/v1';

function parse(value) {
  const link = (value || '').trim();
  if (!link || link.toLowerCase() === PAUSED_WORD) {
    return {url: null, paused: true, reason: 'paused'};
  }

  if (!JOIN_LINK.test(link)) {
    return {url: null, paused: true, reason: 'invalid'};
  }

  return {url: link, paused: false, reason: null};
}

async function readSecret(secret, fetchImpl) {
  const tokenRes = await fetchImpl(METADATA_TOKEN_URL, {
    headers: {'Metadata-Flavor': 'Google'},
  });
  if (!tokenRes.ok) {
    throw new Error(`metadata token request failed: HTTP ${tokenRes.status}`);
  }

  const {access_token: accessToken} = await tokenRes.json();

  const res = await fetchImpl(`${SECRET_MANAGER}/${secret}/versions/latest:access`, {
    headers: {Authorization: `Bearer ${accessToken}`},
  });
  if (!res.ok) {
    throw new Error(`secret access failed: HTTP ${res.status}`);
  }

  const body = await res.json();
  return Buffer.from(body.payload.data, 'base64').toString('utf8');
}

function createInviteLink({
  secret, url, ttl = 60_000, fetch: fetchImpl = globalThis.fetch, logger = noop,
} = {}) {
  if (!secret) {
    const state = url ? parse(url) : {url: null, paused: true, reason: 'unset'};
    if (state.reason === 'invalid') {
      logger('SLACK_INVITE_URL is not a join.slack.com shared invite link; invites are paused');
    }

    return {get: async () => state};
  }

  let cached = null;
  let fetchedAt = 0;
  let inflight = null;

  async function refresh() {
    try {
      const state = parse(await readSecret(secret, fetchImpl));
      if (state.reason === 'invalid') {
        logger('The invite link secret is not a join.slack.com shared invite link; invites are paused');
      } else if (!cached || cached.url !== state.url || cached.paused !== state.paused) {
        logger(state.paused ? 'Invites are paused by the invite link secret' : 'Loaded the invite link from the secret');
      }

      cached = state;
    } catch (error) {
      // Keep serving the last good value; with none, stay paused.
      logger(`Could not read the invite link secret: ${error.message}`);
      cached ||= {url: null, paused: true, reason: 'unavailable'};
    }

    fetchedAt = Date.now();
    return cached;
  }

  return {
    async get() {
      if (cached && Date.now() - fetchedAt < ttl) {
        return cached;
      }

      inflight ||= refresh().finally(() => {
        inflight = null;
      });
      return inflight;
    },
  };
}

/**
 * Whether invites are open, and the link to send people to.
 * INVITES_PAUSED wins over everything; API mode needs no link.
 */
function createInviteGate({
  paused = false, inviteMode, inviteLink, secret, url, fetch, logger,
} = {}) {
  const apiMode = (inviteMode || process.env.SLACK_INVITE_MODE || 'link') === 'api';
  const link = inviteLink || createInviteLink({
    secret, url, fetch, logger,
  });

  return {
    async state() {
      if (paused) {
        return {paused: true, url: null};
      }

      if (apiMode) {
        return {paused: false, url: null};
      }

      return link.get();
    },
  };
}

module.exports = {createInviteLink, createInviteGate, parse};
