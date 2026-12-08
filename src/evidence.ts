import type { Fact, FollowUp, Submission } from './types.js';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const withTimeout = async (f: Fetch, url: string, ms = 8000, init: RequestInit = {}) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await f(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
};

export const parseRepo = (url?: string) => {
  const m = url?.match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/|$)/i);
  return m ? { owner: m[1]!, repo: m[2]! } : null;
};

/** Public GitHub facts. Uses GITHUB_TOKEN if present (higher rate limit), works without it. */
export const githubFacts = async (f: Fetch, url: string | undefined, token?: string): Promise<string[]> => {
  const r = parseRepo(url);
  if (!r) return [url ? `Repository link is not a GitHub repository URL: ${url}` : 'No repository link was given.'];
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'entry-check' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const base = `https://api.github.com/repos/${r.owner}/${r.repo}`;
  const res = await withTimeout(f, base, 8000, { headers });
  if (res.status === 404) return [`Repository ${r.owner}/${r.repo} is not public or does not exist (GitHub 404).`];
  if (res.status === 403 || res.status === 429) return [`GitHub rate limit reached; repository not checked.`];
  if (!res.ok) return [`GitHub returned ${res.status} for ${r.owner}/${r.repo}.`];
  const repo = (await res.json()) as Record<string, unknown>;
  const out = [
    `Repository ${r.owner}/${r.repo} is public. Created ${repo.created_at}. Last push ${repo.pushed_at}.`,
    `Main language: ${repo.language ?? 'not detected'}. License: ${(repo.license as { spdx_id?: string } | null)?.spdx_id ?? 'none'}.`,
  ];
  // Oldest commit: the last page of the commit list, one per page.
  const c = await withTimeout(f, `${base}/commits?per_page=1`, 8000, { headers });
  if (c.ok) {
    const link = c.headers.get('link') ?? '';
    const last = link.match(/[?&]page=(\d+)>; rel="last"/);
    const total = last ? Number(last[1]) : ((await c.clone().json()) as unknown[]).length;
    out.push(`Default branch has ${total} commit(s).`);
    const firstPage = last ? `${base}/commits?per_page=1&page=${last[1]}` : `${base}/commits?per_page=1`;
    const fc = await withTimeout(f, firstPage, 8000, { headers });
    if (fc.ok) {
      const arr = (await fc.json()) as { commit?: { author?: { date?: string } } }[];
      const d = arr[0]?.commit?.author?.date;
      if (d) out.push(`First commit is dated ${d}.`);
    }
  }
  const rd = await withTimeout(f, `${base}/readme`, 8000, { headers: { ...headers, Accept: 'application/vnd.github.raw' } });
  if (rd.ok) {
    const text = await rd.text();
    const runHints = /(npm (install|run|start)|pip install|docker|make |cargo run|go run|python [\w/.-]+\.py)/i.test(text);
    out.push(`README is ${text.length} characters${runHints ? ' and includes run or install commands' : ' with no run or install commands found'}.`);
  } else out.push('No README found.');
  return out;
};

const isYouTube = (u: string) => /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(new URL(u).hostname);

/** Reads the length from the public watch page (lengthSeconds, or the itemprop duration as a fallback). */
export const parseYouTubeLength = (html: string): number | null => {
  const ls = html.match(/"lengthSeconds":"(\d+)"/);
  if (ls) return Number(ls[1]);
  const iso = html.match(/itemprop="duration" content="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/);
  if (iso && (iso[1] || iso[2] || iso[3])) return Number(iso[1] ?? 0) * 3600 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0);
  return null;
};

export const formatLength = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

const youtubeId = (u: string) => {
  const x = new URL(u);
  if (/youtu\.be$/i.test(x.hostname)) return x.pathname.slice(1).split('/')[0] || null;
  return x.searchParams.get('v') ?? x.pathname.match(/\/(?:shorts|embed|live)\/([\w-]+)/)?.[1] ?? null;
};

const youtubeLengthFact = async (f: Fetch, url: string): Promise<string> => {
  const id = youtubeId(url);
  if (!id) return 'Video length could not be read (no video id in the link).';
  try {
    const res = await withTimeout(f, `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, 8000, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; entry-check)', 'Accept-Language': 'en' },
    });
    const sec = res.ok ? parseYouTubeLength(await res.text()) : null;
    return sec === null ? `Video length could not be read from the public YouTube page${res.ok ? '' : ` (HTTP ${res.status})`}.` : `Video is ${formatLength(sec)} long (${sec} seconds, from the public YouTube page).`;
  } catch (e) {
    return `Video length could not be read: ${e instanceof Error ? e.message : String(e)}.`;
  }
};

export const videoFacts = async (f: Fetch, url?: string): Promise<string[]> => {
  if (!url) return ['No video link was given.'];
  try {
    if (isYouTube(url)) {
      const res = await withTimeout(f, `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
      if (res.ok) {
        const j = (await res.json()) as { title?: string; author_name?: string };
        return [`YouTube video is publicly viewable: "${j.title}" by ${j.author_name}.`, await youtubeLengthFact(f, url)];
      }
      return [`YouTube video could not be opened publicly (oEmbed ${res.status}); it may be private or removed.`];
    }
    const res = await withTimeout(f, url, 8000, { method: 'GET', redirect: 'follow' });
    return [`Video link answers with HTTP ${res.status}${res.ok ? '' : ' (not reachable)'}.`];
  } catch (e) {
    return [`Video link could not be reached: ${e instanceof Error ? e.message : String(e)}.`];
  }
};

export const demoFacts = async (f: Fetch, url?: string): Promise<string[]> => {
  if (!url) return ['No live demo link was given.'];
  try {
    const res = await withTimeout(f, url, 8000, { method: 'GET', redirect: 'follow' });
    return [`Live demo answers with HTTP ${res.status}${res.ok ? '' : ' (not reachable)'}.`];
  } catch (e) {
    return [`Live demo could not be reached: ${e instanceof Error ? e.message : String(e)}.`];
  }
};

/** Collect every fact in parallel; each collector fails on its own without sinking the rest. */
export const collectFacts = async (f: Fetch, s: Submission, githubToken?: string): Promise<Fact[]> => {
  const safe = async (p: () => Promise<string[]>, what: string) => {
    try {
      return await p();
    } catch (e) {
      return [`${what} check failed: ${e instanceof Error ? e.message : String(e)}`];
    }
  };
  const [gh, vid, demo] = await Promise.all([
    safe(() => githubFacts(f, s.repoUrl, githubToken), 'Repository'),
    safe(() => videoFacts(f, s.videoUrl), 'Video'),
    safe(() => demoFacts(f, s.demoUrl), 'Demo'),
  ]);
  const words = s.description.trim().split(/\s+/).filter(Boolean).length;
  const facts: Omit<Fact, 'id'>[] = [
    ...gh.map((text) => ({ source: 'github' as const, text })),
    ...vid.map((text) => ({ source: 'video' as const, text })),
    ...demo.map((text) => ({ source: 'demo' as const, text })),
    { source: 'text', text: `Description is ${words} words long. Title: "${s.title}".` },
  ];
  // The description itself is evidence for rules about what it must explain. Quoted, so the reviewer can cite it.
  const desc = s.description.trim();
  if (desc) facts.push({ source: 'text', text: `Submission description (verbatim${desc.length > 6000 ? ', first 6000 characters' : ''}): "${desc.slice(0, 6000)}"` });
  return facts.map((x, i) => ({ ...x, id: `E${i + 1}` }));
};

const pageText = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Second-round collectors, run only when the reviewer asks for them because a verdict was unknown.
 * Each returns plain facts; failures are facts too.
 */
export const followUpFacts = async (
  f: Fetch,
  s: Submission,
  asks: FollowUp[],
  window: { start: string; end: string } | null,
  token?: string
): Promise<Omit<Fact, 'id'>[]> => {
  const r = parseRepo(s.repoUrl);
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'entry-check' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const base = r ? `https://api.github.com/repos/${r.owner}/${r.repo}` : '';
  const one = async (ask: FollowUp): Promise<Omit<Fact, 'id'>> => {
    try {
      if (ask === 'readme_text') {
        if (!r) return { source: 'github', text: 'README text not fetched: no GitHub repository link.' };
        const res = await withTimeout(f, `${base}/readme`, 8000, { headers: { ...headers, Accept: 'application/vnd.github.raw' } });
        if (!res.ok) return { source: 'github', text: `README text could not be read (GitHub ${res.status}).` };
        const t = (await res.text()).trim();
        return { source: 'github', text: `README text (verbatim${t.length > 3000 ? ', first 3000 characters' : ''}): "${t.slice(0, 3000)}"` };
      }
      if (ask === 'commits_in_window') {
        if (!r) return { source: 'github', text: 'Commits in the window not counted: no GitHub repository link.' };
        if (!window) return { source: 'github', text: 'Commits in the window not counted: the rules state no build window.' };
        const q = `since=${encodeURIComponent(new Date(window.start).toISOString())}&until=${encodeURIComponent(new Date(new Date(window.end).getTime() + 86_399_999).toISOString())}`;
        const res = await withTimeout(f, `${base}/commits?per_page=1&${q}`, 8000, { headers });
        if (!res.ok) return { source: 'github', text: `Commits in the window could not be counted (GitHub ${res.status}).` };
        const last = (res.headers.get('link') ?? '').match(/[?&]page=(\d+)>; rel="last"/);
        const n = last ? Number(last[1]) : ((await res.json()) as unknown[]).length;
        return { source: 'github', text: `Default branch has ${n} commit(s) dated inside the build window ${window.start} to ${window.end}.` };
      }
      if (!s.demoUrl) return { source: 'demo', text: 'Demo page text not fetched: no demo link.' };
      const res = await withTimeout(f, s.demoUrl, 8000, { redirect: 'follow' });
      const html = await res.text();
      const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? '';
      return { source: 'demo', text: `Demo page (HTTP ${res.status}) title "${title}", text begins: "${pageText(html).slice(0, 600)}"` };
    } catch (e) {
      return { source: ask === 'demo_page_text' ? 'demo' : 'github', text: `${ask} could not be collected: ${e instanceof Error ? e.message : String(e)}.` };
    }
  };
  return Promise.all([...new Set(asks)].map(one));
};
