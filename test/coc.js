'use strict';

const assert = require('assert');
const nock = require('nock');
const request = require('supertest');
const {renderMarkdown, loadCoc} = require('../lib/coc');
const slackin = require('../lib');

describe('coc', () => {
  describe('renderMarkdown()', () => {
    it('renders headings, paragraphs, lists, rules, bold and links', () => {
      const html = renderMarkdown([
        '# Title',
        '',
        'Line one',
        'line two **bold**.',
        '',
        '* first',
        '* [link](https://example.com/a)',
        '',
        '---',
      ].join('\n'));

      assert.strictEqual(html, [
        '<h3>Title</h3>',
        '<p>Line one line two <strong>bold</strong>.</p>',
        '<ul><li>first</li><li><a href="https://example.com/a" rel="noopener" target="_blank">link</a></li></ul>',
        '<hr>',
      ].join('\n'));
    });

    it('escapes HTML and refuses non-http links', () => {
      const html = renderMarkdown('<script>alert(1)</script> [x](javascript:alert(1)) [y](https://a.example/"onmouseover="z)');
      assert.ok(!html.includes('<script>'));
      assert.ok(!html.includes('href="javascript'));
      assert.ok(!html.includes('"onmouseover="'));
    });
  });

  describe('loadCoc()', () => {
    it('returns null (link-only) when the source cannot be fetched', async () => {
      const fetch = async () => ({ok: false, status: 404});
      assert.strictEqual(await loadCoc('https://coc.example/missing.md', {fetch}), null);
    });
  });

  describe('GET /', () => {
    beforeEach(() => {
      nock('https://slack.com')
        .post('/api/users.list')
        .reply(200, {ok: true, members: [{}], response_metadata: {next_cursor: ''}});
      nock('https://slack.com')
        .post('/api/team.info')
        .reply(200, {ok: true, team: {name: 'Test Team', icon: {}}});
    });

    it('shows the CoC text with the checkbox disabled until it is read', async () => {
      const fetch = async url => {
        assert.strictEqual(url, 'https://coc.example/coc.md');
        return {ok: true, status: 200, text: async () => '# Be kind\n\nPlease.'};
      };

      const app = slackin({
        token: 'mytoken',
        org: 'myorg',
        inviteUrl: 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456',
        coc: 'https://example.com/coc',
        cocSource: 'https://coc.example/coc.md',
        fetch,
      });

      // let the startup fetch finish
      await new Promise(resolve => {
        setTimeout(resolve, 50);
      });

      const res = await request(app).get('/').expect(200);
      assert.ok(res.text.includes('<h3>Be kind</h3>'));
      assert.match(res.text, /name="coc"[^>]*disabled/);
    });

    it('replaces the form with a notice while invites are paused', async () => {
      const app = slackin({token: 'mytoken', org: 'myorg', invitesPaused: true});
      const res = await request(app).get('/').expect(200);
      assert.ok(res.text.includes('Invites are paused right now.'));
      assert.ok(!res.text.includes('id="invite"'));
    });
  });
});
