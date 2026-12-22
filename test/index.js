'use strict';

const nock = require('nock');
const request = require('supertest');
const slackin = require('../lib');

describe('slackin', () => {
  describe('POST /invite', () => {
    beforeEach(() => {
      // Mock Slack Web API endpoints (SDK uses POST to slack.com)
      nock('https://slack.com')
        .post('/api/users.list')
        .reply(200, {
          ok: true,
          members: [{}],
          response_metadata: {next_cursor: ''},
        });

      nock('https://slack.com')
        .post('/api/team.info')
        .reply(200, {
          ok: true,
          team: {name: 'Test Team', icon: {}},
        });
    });

    it('returns success for a successful invite (link mode)', done => {
      const opts = {
        token: 'mytoken',
        org: 'myorg',
        inviteMode: 'link', // Use link mode (default)
        inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
      };

      const app = slackin(opts);

      request(app)
        .post('/invite')
        .send({email: 'foo@example.com'})
        .expect('Content-Type', /json/)
        .expect(303, {
          msg: 'Sending you to Slack...',
          redirectUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
        })
        .end(done);
    });

    it('silently drops invite for blocked domain (JSON blocklist)', done => {
      const opts = {
        token: 'mytoken',
        org: 'myorg',
        inviteMode: 'link',
        inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
        blockDomains: '["spam.com","disposable.net"]',
      };

      const app = slackin(opts);

      request(app)
        .post('/invite')
        .send({email: 'attacker@spam.com'})
        .expect('Content-Type', /json/)
        .expect(200, {
          msg: 'WOOT. Check your email!',
          redirectUrl: 'https://myorg.slack.com/',
        })
        .end(done);
    });

    it('silently drops invite for blocked domain (plain-text blocklist)', done => {
      const opts = {
        token: 'mytoken',
        org: 'myorg',
        inviteMode: 'link',
        inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
        blockDomains: 'spam.com\ndisposable.net',
      };

      const app = slackin(opts);

      request(app)
        .post('/invite')
        .send({email: 'attacker@spam.com'})
        .expect('Content-Type', /json/)
        .expect(200, {
          msg: 'WOOT. Check your email!',
          redirectUrl: 'https://myorg.slack.com/',
        })
        .end(done);
    });

    it('allows any non-blocked email when SLACKIN_EMAILS is not set', done => {
      const opts = {
        token: 'mytoken',
        org: 'myorg',
        inviteMode: 'link',
        inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
        blockDomains: '["spam.com"]',
      };

      const app = slackin(opts);

      request(app)
        .post('/invite')
        .send({email: 'user@gmail.com'})
        .expect('Content-Type', /json/)
        .expect(303, {
          msg: 'Sending you to Slack...',
          redirectUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
        })
        .end(done);
    });

    it('refuses invites in link mode when no invite link is set', done => {
      const app = slackin({token: 'mytoken', org: 'myorg', inviteMode: 'link'});

      request(app)
        .post('/invite')
        .send({email: 'foo@example.com'})
        .expect('Content-Type', /json/)
        .expect(503, {msg: 'Invites are paused right now. Please try again later.'})
        .end(done);
    });

    it('refuses invites when INVITES_PAUSED is set, even with a link', done => {
      const app = slackin({
        token: 'mytoken', org: 'myorg', inviteMode: 'link', inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456', invitesPaused: true,
      });

      request(app)
        .post('/invite')
        .send({email: 'foo@example.com'})
        .expect(503)
        .end(done);
    });

    it('refuses invites when the invite link source says paused', done => {
      const app = slackin({
        token: 'mytoken',
        org: 'myorg',
        inviteMode: 'link',
        inviteLink: {get: async () => ({url: null, paused: true})},
      });

      request(app)
        .post('/invite')
        .send({email: 'foo@example.com'})
        .expect(503)
        .end(done);
    });

    it('still requires the CoC to be ticked', done => {
      const app = slackin({
        token: 'mytoken', org: 'myorg', inviteMode: 'link', inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456', coc: 'https://example.com/coc',
      });

      request(app)
        .post('/invite')
        .send({email: 'foo@example.com'})
        .expect(400, {msg: 'Agreement to CoC is mandatory'})
        .end(done);
    });

    it('has no /slack/commands route unless the slash command is configured', done => {
      const app = slackin({token: 'mytoken', org: 'myorg'});

      request(app)
        .post('/slack/commands')
        .send('text=pause')
        .expect(404)
        .end(done);
    });

    it('returns success for API mode invite', done => {
      const opts = {
        token: 'mytoken',
        org: 'myorg',
        inviteMode: 'api',
      };

      // Mock admin.users.invite API - allow any body
      nock('https://slack.com')
        .post('/api/admin.users.invite', () => true)
        .reply(200, {ok: true});

      const app = slackin(opts);

      request(app)
        .post('/invite')
        .send({email: 'foo@example.com'})
        .expect('Content-Type', /json/)
        .expect(200, {
          msg: 'WOOT. Check your email!',
          redirectUrl: 'https://myorg.slack.com/',
        })
        .end(done);
    });
  });

  describe('GET /.well-known/acme-challenge/:id', () => {
    beforeEach(() => {
      process.env.SLACKIN_LETSENCRYPT = 'letsencrypt-challenge';

      // Mock Slack Web API endpoints
      nock('https://slack.com')
        .post('/api/users.list')
        .reply(200, {
          ok: true,
          members: [{}],
          response_metadata: {next_cursor: ''},
        });

      nock('https://slack.com')
        .post('/api/team.info')
        .reply(200, {
          ok: true,
          team: {name: 'Test Team', icon: {}},
        });
    });

    it('returns the contents of the letsencrypt token', done => {
      const opts = {
        token: 'mytoken',
        org: 'myorg',
        letsencrypt: 'letsencrypt-challenge',
      };
      const app = slackin(opts);

      request(app)
        .get('/.well-known/acme-challenge/deadbeef')
        .expect(200, 'letsencrypt-challenge')
        .end(done);
    });
  });
});
