import test from 'node:test';
import assert from 'node:assert/strict';
import { dateWindow, normalizeProfile, weeklyTotals, renderPanel, fetchProfile } from './generate-activity.mjs';

const now = new Date('2026-12-29T16:00:00Z');
const {start, end, from} = dateWindow(now);
function response({zero = false} = {}) {
  const days = Array.from({length:90}, (_, i) => ({
    date:new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0,10),
    contributionCount:zero ? 0 : i % 5
  }));
  return {data:{
    user:{
      login:'lisnildo', repositories:{totalCount:zero ? 0 : 2},
      contributionsCollection:{contributionCalendar:{totalContributions:days.reduce((sum,d)=>sum+d.contributionCount,0),weeks:[{contributionDays:days}]}},
      recent:{nodes:zero ? [] : [{nameWithOwner:'lisnildo/repo',url:'https://github.com/lisnildo/repo',pushedAt:'2026-12-28T13:00:00Z',isPrivate:false,isFork:true}]}
    }, publicPullRequests:{issueCount:zero ? 0 : 3}
  }};
}

test('90-day window includes today and crosses the year boundary correctly', () => {
  assert.equal(start,'2026-10-01');
  assert.equal(end,'2026-12-29');
  assert.equal(dateWindow(new Date('2027-01-01T00:01:00Z')).start,'2026-10-04');
});

test('uses actual daily contributions, public PR count and public repository count', () => {
  const data = normalizeProfile(response(), 'lisnildo', now);
  assert.equal(data.days.length,90);
  assert.deepEqual(data.metrics,{contributions:180,publicPullRequests:3,publicRepositories:2});
  assert.equal(weeklyTotals(data.days).reduce((sum,w)=>sum+w.count,0),180);
  assert.equal(data.recent[0].isFork,true);
  assert.equal(weeklyTotals(data.days)[0].start,start);
  assert.equal(weeklyTotals(data.days).at(-1).end,end);
});

test('refuses partial, inconsistent, invalid or private data rather than replacing it with zeros', () => {
  const partial = response();
  partial.data.user.contributionsCollection.contributionCalendar.weeks[0].contributionDays.pop();
  assert.throws(()=>normalizeProfile(partial,'lisnildo',now),/incompleto/);
  const mismatch = response();
  mismatch.data.user.contributionsCollection.contributionCalendar.totalContributions++;
  assert.throws(()=>normalizeProfile(mismatch,'lisnildo',now),/não corresponde/);
  const invalid = response();
  invalid.data.publicPullRequests.issueCount=-1;
  assert.throws(()=>normalizeProfile(invalid,'lisnildo',now),/inválido/);
  const privateRepo = response();
  privateRepo.data.user.recent.nodes[0].isPrivate=true;
  assert.throws(()=>normalizeProfile(privateRepo,'lisnildo',now),/somente repositórios públicos/);
  assert.throws(()=>normalizeProfile({data:response().data,errors:[{message:'permission denied'}]},'lisnildo',now),/incompletos/);
});

test('empty account remains a genuine zero with a flat baseline and no fabricated updates', () => {
  const data = normalizeProfile(response({zero:true}),'lisnildo',now);
  assert.equal(data.metrics.contributions,0);
  for (const mobile of [false,true]) for (const dark of [false,true]) {
    const svg=renderPanel(data,{mobile,dark});
    assert.match(svg,/Sem contribuições neste período/);
    assert.match(svg,/Sem atualizações públicas disponíveis/);
    assert.doesNotMatch(svg,/NaN|Infinity/);
    assert.match(svg,/@media\(prefers-reduced-motion:reduce\)/);
  }
});

test('SVG text escapes external strings and labels the actual data window', () => {
  const external = response();
  external.data.user.recent.nodes[0].nameWithOwner='owner/<script>&test';
  const svg=renderPanel(normalizeProfile(external,'lisnildo',now));
  assert.match(svg,/&lt;script&gt;&amp;test/);
  assert.doesNotMatch(svg,/<script>/);
  assert.match(svg,/01 out — 29 dez 2026 · 90 dias/);
  assert.match(svg,/3 pull requests públicos/);
  assert.match(svg,/incluindo forks/);
});

test('rejects an invalid account name before making a request', () => {
  assert.throws(()=>fetchProfile('bad name;command',now),/usuário inválido/);
});
