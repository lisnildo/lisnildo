import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 86_400_000;
const DAY_COUNT = 90;
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const QUERY = `query ProfileActivity($login:String!,$from:DateTime!,$to:DateTime!,$prQuery:String!) {
  user(login:$login) {
    login url
    repositories(privacy:PUBLIC,ownerAffiliations:[OWNER]) { totalCount }
    contributionsCollection(from:$from,to:$to) {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    recent:repositories(first:10,privacy:PUBLIC,ownerAffiliations:[OWNER],orderBy:{field:PUSHED_AT,direction:DESC}) {
      nodes { nameWithOwner url pushedAt isPrivate isFork }
    }
  }
  publicPullRequests:search(query:$prQuery,type:ISSUE,first:1) { issueCount }
}`;

export function dateWindow(now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('Data de atualização inválida.');
  const end = now.toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - (DAY_COUNT - 1) * DAY).toISOString().slice(0, 10);
  return { start, end, from: `${start}T00:00:00Z`, to: now.toISOString() };
}

function integer(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Dado inválido ou ausente: ${name}.`);
  return value;
}

export function normalizeProfile(response, login, now = new Date()) {
  if (response.errors?.length) throw new Error('O GitHub retornou dados incompletos.');
  const source = response.data;
  const user = source?.user;
  if (!user || user.login.toLowerCase() !== login.toLowerCase()) throw new Error('Perfil não encontrado.');
  const window = dateWindow(now);
  const calendar = user.contributionsCollection?.contributionCalendar;
  if (!Array.isArray(calendar?.weeks)) throw new Error('Calendário de contribuições ausente.');
  const byDate = new Map();
  for (const week of calendar.weeks) {
    if (!Array.isArray(week.contributionDays)) throw new Error('Semana incompleta.');
    for (const day of week.contributionDays) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date)) throw new Error('Data do calendário inválida.');
      if (day.date < window.start || day.date > window.end) continue;
      if (byDate.has(day.date)) throw new Error('O calendário contém datas duplicadas.');
      byDate.set(day.date, integer(day.contributionCount, 'contribuições diárias'));
    }
  }
  const days = [];
  for (let offset = 0; offset < DAY_COUNT; offset++) {
    const date = new Date(Date.parse(window.from) + offset * DAY).toISOString().slice(0, 10);
    if (!byDate.has(date)) throw new Error(`Calendário incompleto: ${date}.`);
    days.push({ date, count: byDate.get(date) });
  }
  const contributions = days.reduce((sum, day) => sum + day.count, 0);
  if (integer(calendar.totalContributions, 'total do calendário') !== contributions) {
    throw new Error('O total do calendário não corresponde aos dias recebidos.');
  }
  if (!Array.isArray(user.recent?.nodes)) throw new Error('Lista de atualizações ausente.');
  const recent = user.recent.nodes.map(repo => {
    if (repo.isPrivate !== false) throw new Error('O painel aceita somente repositórios públicos.');
    if (typeof repo.nameWithOwner !== 'string' || !repo.nameWithOwner.trim()) throw new Error('Repositório inválido.');
    if (typeof repo.url !== 'string' || !repo.url.startsWith('https://github.com/')) throw new Error('URL de repositório inválida.');
    if (repo.pushedAt !== null && !Number.isFinite(Date.parse(repo.pushedAt))) throw new Error('Data de atualização inválida.');
    return { name: repo.nameWithOwner, url: repo.url, pushedAt: repo.pushedAt, isFork: repo.isFork === true };
  }).filter(repo => repo.pushedAt).sort((a, b) => Date.parse(b.pushedAt) - Date.parse(a.pushedAt)).slice(0, 2);
  return {
    login: user.login,
    generatedAt: now.toISOString(),
    window: { start: window.start, end: window.end, days: DAY_COUNT, timezone: 'UTC' },
    metrics: {
      contributions,
      publicPullRequests: integer(source.publicPullRequests?.issueCount, 'pull requests públicos'),
      publicRepositories: integer(user.repositories?.totalCount, 'repositórios públicos')
    },
    days,
    recent,
    source: 'https://github.com/' + user.login,
    scope: 'Calendário de contribuições do GitHub; PRs públicos criados na janela; repositórios públicos do proprietário, incluindo forks.'
  };
}

export function weeklyTotals(days) {
  const result = [];
  for (const day of days) {
    const date = new Date(`${day.date}T00:00:00Z`);
    const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
    let week = result.at(-1);
    if (!week || week.key !== monday) {
      week = { key: monday, start: day.date, end: day.date, count: 0 };
      result.push(week);
    }
    week.count += day.count;
    week.end = day.date;
  }
  return result;
}

const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
const shortDate = value => { const d = new Date(value.slice(0, 10) + 'T00:00:00Z'); return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]}`; };
const fullDate = value => `${shortDate(value)} ${value.slice(0, 4)}`;
const number = value => new Intl.NumberFormat('pt-BR').format(value);
const shorten = (value, length) => [...value].length > length ? [...value].slice(0, length - 1).join('') + '…' : value;

export function renderPanel(data, { dark = true, mobile = false } = {}) {
  const c = dark
    ? { bg:'#0b1422', text:'#edf5ff', muted:'#a0b4ca', border:'#293c53', grid:'#213248', cyan:'#51deec', blue:'#8baaff', area:'#38a9cf' }
    : { bg:'#f8fbff', text:'#192c45', muted:'#52677e', border:'#c9d8e7', grid:'#e0e9f2', cyan:'#147c91', blue:'#4665b0', area:'#2697b3' };
  const width = mobile ? 480 : 1200;
  const height = mobile ? 846 : 664;
  const margin = mobile ? 24 : 48;
  const weeks = weeklyTotals(data.days);
  const max = Math.max(1, ...weeks.map(week => week.count));
  const ceiling = Math.max(2, Math.ceil(max / 2) * 2);
  const plot = mobile ? {x:50,y:338,width:400,height:174} : {x:88,y:318,width:1064,height:148};
  const points = weeks.map((week, index) => ({
    x: plot.x + index * plot.width / Math.max(1, weeks.length - 1),
    y: plot.y + plot.height - week.count / ceiling * plot.height,
    week
  }));
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ');
  const area = `${line} L${(plot.x + plot.width).toFixed(2)} ${plot.y + plot.height} L${plot.x} ${plot.y + plot.height} Z`;
  const text = (x, y, value, size = 18, fill = c.text, extra = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" ${extra}>${escape(value)}</text>`;
  const split = (width - margin * 2) / 3;
  const stats = [
    { value:data.metrics.contributions, label:'Contribuições', detail:'últimos 90 dias', color:c.cyan },
    { value:data.metrics.publicPullRequests, label:'PRs públicos', detail:'últimos 90 dias', color:c.blue },
    { value:data.metrics.publicRepositories, label:'Repositórios', detail:'públicos · inclui forks', color:c.text }
  ];
  const statMarkup = stats.map((stat, index) => {
    const x = margin + split * index + (mobile ? split / 2 : 0);
    const anchor = mobile ? 'text-anchor="middle"' : '';
    const divider = index ? `<path d="M${margin + split * index - (mobile ? 0 : 20)} ${mobile ? 122 : 134}v104" stroke="${c.border}"/>` : '';
    return divider
      + text(x, mobile ? 164 : 176, number(stat.value), mobile ? 48 : 52, stat.color, `${anchor} font-weight="650"`)
      + text(x, mobile ? 200 : 210, stat.label, mobile ? 20 : 19, c.text, anchor)
      + text(x, mobile ? 226 : 236, mobile && index === 2 ? 'públicos · forks' : stat.detail, 15, c.muted, anchor);
  }).join('');
  const grid = [0, .5, 1].map(position => {
    const y = plot.y + plot.height * position;
    return `<path d="M${plot.x} ${y}h${plot.width}" stroke="${c.grid}" stroke-dasharray="4 7"/>`
      + text(plot.x - 16, y + 6, number(Math.round(ceiling * (1 - position))), mobile ? 20 : 15, c.muted, 'text-anchor="end"');
  }).join('');
  const labels = [0, Math.floor((points.length - 1) / 2), points.length - 1].map((index, i) =>
    text(points[index].x, plot.y + plot.height + (mobile ? 36 : 32), shortDate(i === 2 ? data.window.end : points[index].week.start), mobile ? 20 : 15, c.muted, `text-anchor="${i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}"`)
  ).join('');
  const recentY = mobile ? 610 : 548;
  const recent = data.recent.length
    ? data.recent.map((repo, i) => {
      const y = recentY + (mobile ? 62 : 40) + i * (mobile ? 48 : 32);
      return text(margin, y, shorten(repo.name, mobile ? 22 : 66), mobile ? 20 : 18, c.text)
        + text(width - margin, y, fullDate(repo.pushedAt), mobile ? 17 : 16, c.muted, 'text-anchor="end"');
    }).join('')
    : text(margin, recentY + (mobile ? 62 : 40), 'Sem atualizações públicas disponíveis.', mobile ? 23 : 18, c.muted);
  const description = `${number(data.metrics.contributions)} contribuições e ${number(data.metrics.publicPullRequests)} pull requests públicos nos últimos 90 dias; ${number(data.metrics.publicRepositories)} repositórios públicos, incluindo forks. Atualizado em ${fullDate(data.generatedAt)} UTC.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
<title id="title">Atividade de ${escape(data.login)} no GitHub</title>
<desc id="description">${escape(description)} Primeira e última semanas podem ser parciais.</desc>
<defs>
  <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0"><stop stop-color="${c.cyan}"/><stop offset="1" stop-color="${c.blue}"/></linearGradient>
  <linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${c.area}" stop-opacity=".22"/><stop offset="1" stop-color="${c.area}" stop-opacity="0"/></linearGradient>
</defs>
<style>
text{font-family:'Segoe UI',Arial,sans-serif}
.trace{stroke-dasharray:1800;stroke-dashoffset:0;animation:draw 1.8s ease-out both}
@keyframes draw{from{stroke-dashoffset:1800}to{stroke-dashoffset:0}}
@media(prefers-reduced-motion:reduce){.trace{animation:none}}
</style>
<rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="20" fill="${c.bg}" stroke="${c.border}"/>
${text(margin, 46, 'ATIVIDADE NO GITHUB', mobile ? 23 : 18, c.cyan, 'letter-spacing="2" font-weight="600"')}
${text(mobile ? margin : width - margin, mobile ? 82 : 46, `Atualizado em ${fullDate(data.generatedAt)} · UTC`, mobile ? 20 : 16, c.muted, mobile ? '' : 'text-anchor="end"')}
${mobile ? '' : text(margin, 92, 'Histórico de contribuições e atualizações.', 27, c.text, 'font-weight="600"')}
${statMarkup}
${text(margin, mobile ? 282 : 282, 'Contribuições por semana', mobile ? 27 : 21, c.text, 'font-weight="600"')}
${text(mobile ? margin : width - margin, mobile ? 314 : 282, `${shortDate(data.window.start)} — ${fullDate(data.window.end)} · 90 dias`, mobile ? 20 : 16, c.muted, mobile ? '' : 'text-anchor="end"')}
${grid}
<path d="${area}" fill="url(#area)"/>
<path class="trace" d="${line}" stroke="url(#accent)" stroke-width="3.5" fill="none" stroke-linejoin="round" stroke-linecap="round"/>
${points.map(point => `<circle cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="${mobile ? 4 : 3.5}" fill="${c.cyan}"><title>${escape(`${shortDate(point.week.start)} a ${shortDate(point.week.end)}: ${point.week.count} contribuições`)}</title></circle>`).join('')}
${labels}
${data.metrics.contributions === 0 ? text(plot.x + plot.width / 2, plot.y + plot.height / 2, 'Sem contribuições neste período', mobile ? 23 : 20, c.muted, 'text-anchor="middle"') : ''}
<path d="M${margin} ${mobile ? 570 : 516}H${width - margin}" stroke="${c.border}"/>
${text(margin, recentY, 'Últimas atualizações públicas', mobile ? 25 : 20, c.text, 'font-weight="600"')}
${recent}
${text(margin, mobile ? 780 : 644, 'Fonte: GitHub · atualização diária', mobile ? 20 : 15, c.muted)}
${mobile ? text(margin, 813, 'Semanas das extremidades podem ser parciais.', 18, c.muted) : text(width - margin, 644, 'Semanas das extremidades podem ser parciais.', 15, c.muted, 'text-anchor="end"')}
</svg>\n`;
}

export function fetchProfile(login, now = new Date()) {
  if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(login)) throw new Error('Nome de usuário inválido.');
  const window = dateWindow(now);
  const variables = {
    login, from:window.from, to:window.to,
    prQuery:`is:pr is:public author:${login} created:${window.start}..${window.end}`
  };
  const result = spawnSync('gh', ['api', 'graphql', '--input', '-'], {
    input:JSON.stringify({query:QUERY,variables}), encoding:'utf8', maxBuffer:8 * 1024 * 1024
  });
  if (result.status !== 0) throw new Error('Consulta ao GitHub falhou; nenhum painel foi substituído.');
  return normalizeProfile(JSON.parse(result.stdout), login, now);
}

function main() {
  const data = fetchProfile(process.env.PROFILE_LOGIN || 'lisnildo');
  // Construct every artifact before the first write: API/validation failures retain the prior snapshot.
  const artifacts = {
    'activity-data.json': JSON.stringify(data, null, 2) + '\n',
    'activity-dark.svg': renderPanel(data),
    'activity-light.svg': renderPanel(data, {dark:false}),
    'activity-mobile-dark.svg': renderPanel(data, {mobile:true}),
    'activity-mobile-light.svg': renderPanel(data, {mobile:true,dark:false})
  };
  const output = resolve(dirname(fileURLToPath(import.meta.url)), '../assets');
  mkdirSync(output, {recursive:true});
  for (const [name, content] of Object.entries(artifacts)) writeFileSync(resolve(output, name), content);
  console.log(JSON.stringify({login:data.login,window:data.window,metrics:data.metrics,generatedAt:data.generatedAt}));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
