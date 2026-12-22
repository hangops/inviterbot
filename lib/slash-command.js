'use strict';

/**
 * `/invite-link` Slack slash command: lets workspace admins change or pause
 * the shared invite link from the admin channel.
 *
 *   /invite-link https://join.slack.com/t/...   set a new link
 *   /invite-link pause                           pause invites
 *   /invite-link status                          show what's live, and its age
 *
 * Every request must carry a valid Slack signature, come from the admin
 * channel, and be sent by a workspace admin or owner.
 */

const crypto = require('node:crypto');
const {Buffer} = require('node:buffer');
const express = require('express');

const MAX_SKEW_SECONDS = 5 * 60;
const DAY = 24 * 60 * 60 * 1000;

const HELP = [
  '`/invite-link https://join.slack.com/t/...` sets a new invite link',
  '`/invite-link pause` pauses invites (set a link again to reopen)',
  '`/invite-link status` shows what is live and how old it is',
].join('\n');

function verifySlackSignature(signingSecret, {timestamp, signature, rawBody}, now) {
  if (!timestamp || !signature || rawBody === undefined) {
    return false;
  }

  if (Math.abs((now / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS) {
    return false;
  }

  const expected = Buffer.from(`v0=${crypto
    .createHmac('sha256', signingSecret)
    .update(`v0:${timestamp}:${rawBody}`)
    .digest('hex')}`);
  const given = Buffer.from(signature);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

// Show only the end of a link, so the channel doesn't hold a usable copy
function tail(url) {
  return `…${url.slice(-6)}`;
}

function ago(date, now) {
  if (!date) {
    return '';
  }

  const days = Math.floor((now - date.getTime()) / DAY);
  if (days < 1) {
    return ', set today';
  }

  return `, set ${days} day${days === 1 ? '' : 's'} ago`;
}

// Slack may wrap a link as <https://...> or <https://...|label>
function unwrap(text) {
  return text.replace(/^<([^|>]+)(\|[^>]*)?>$/, '$1');
}

async function status({state, link}, now) {
  const [current, since] = await Promise.all([state(), link.since().catch(() => null)]);
  if (current.paused) {
    return `Invites are paused${ago(since, now)}.`;
  }

  return `Invites are open with link ${tail(current.url)}${ago(since, now)}. `
    + 'Slack links stop working after 30 days or 400 joins.';
}

async function run(text, user, {state, link}, now) {
  const arg = unwrap(text.trim());

  if (arg === '' || arg === 'status') {
    return {text: await status({state, link}, now)};
  }

  if (arg === 'help') {
    return {text: HELP};
  }

  if (arg === 'pause') {
    await link.set('paused');
    return {
      inChannel: true,
      text: `<@${user}> paused invites. The signup page shows "paused" within a minute.`,
    };
  }

  const next = await link.set(arg);
  return {
    inChannel: true,
    text: `<@${user}> set a new invite link (${tail(next.url)}). Signups use it within a minute.`,
  };
}

function createSlashCommand({
  signingSecret, adminChannel, state, link, isAdmin, logger = () => undefined, now = () => Date.now(),
}) {
  const router = express.Router(); // eslint-disable-line new-cap

  const body = express.urlencoded({
    extended: false,
    verify(req, res, buf) {
      req.rawBody = buf.toString('utf8');
    },
  });

  router.post('/slack/commands', body, async (req, res) => {
    const reply = ({text, inChannel = false}) =>
      res.json({response_type: inChannel ? 'in_channel' : 'ephemeral', text});

    const signed = verifySlackSignature(signingSecret, {
      timestamp: req.get('X-Slack-Request-Timestamp'),
      signature: req.get('X-Slack-Signature'),
      rawBody: req.rawBody,
    }, now());
    if (!signed) {
      return res.status(401).send('Invalid signature');
    }

    const {channel_id: channel, user_id: user, text = ''} = req.body;

    if (channel !== adminChannel) {
      return reply({text: '`/invite-link` only works in the admin channel.'});
    }

    try {
      if (!await isAdmin(user)) {
        logger(`Refused /invite-link from ${user}: not a workspace admin`);
        return reply({text: 'Only workspace admins and owners can change the invite link.'});
      }

      const result = await run(text, user, {state, link}, now());
      if (result.inChannel) {
        logger(`/invite-link by ${user}: ${text.trim().startsWith('pause') ? 'paused' : 'new link'}`);
      }

      return reply(result);
    } catch (error) {
      logger(`/invite-link by ${user} failed: ${error.message}`);
      return reply({text: `Nothing changed: ${error.message}`});
    }
  });

  return router;
}

/**
 * Mount `/slack/commands` when it is configured. Needs a signing secret, an
 * admin channel, and an invite link stored in Secret Manager.
 */
function mountSlashCommand(app, {
  signingSecret, adminChannel, gate, slackClient, logger,
}) {
  if (!signingSecret || !adminChannel) {
    return false;
  }

  if (!gate.link.writable) {
    logger('/invite-link is configured but SLACK_INVITE_URL_SECRET is not; the command is off');
    return false;
  }

  app.use(createSlashCommand({
    signingSecret,
    adminChannel,
    state: gate.state,
    link: gate.link,
    logger,
    async isAdmin(user) {
      const {user: info} = await slackClient.users.info({user});
      return Boolean(info && (info.is_admin || info.is_owner));
    },
  }));
  logger('/invite-link slash command is on');
  return true;
}

module.exports = {createSlashCommand, mountSlashCommand, verifySlackSignature};
