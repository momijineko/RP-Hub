import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function reviewed(comments, sha) {
    const summary = comments.findLast(c => c.user?.id === 199175422 && c.user.type === 'Bot'
        && c.body?.startsWith('<!-- codex-pull-request-review-summary -->'));
    const data = summary?.body.match(/<!-- codex-review-state:v1 (.*?) -->/)?.[1];
    if (!data || !sha) return false;
    const { code_review: code, security_review: security } = JSON.parse(data);
    const clean = review => review?.commit_sha === sha && review.status === 'completed'
        && review.has_unresolved_findings === false;
    return clean(code) && (!security?.status || clean(security));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { GITHUB_REPOSITORY, PR, HEAD_SHA } = process.env;
    const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/${path}`,
        '--paginate', '--slurp'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })).flat();
    for (let attempt = 0; ; attempt++) {
        const [pr] = api(`pulls/${PR}`);
        if (pr.head.sha !== HEAD_SHA || pr.draft || pr.state !== 'open') throw Error('PR changed; review the new head.');
        if (reviewed(api(`issues/${PR}/comments?per_page=100`), HEAD_SHA)) {
            console.log(`Codex review completed: ${HEAD_SHA}`);
            break;
        }
        if (attempt === 69) throw Error('No clean review for this SHA. Resolve findings, request @codex review and rerun.');
        console.log(`Waiting for Codex review of ${HEAD_SHA}`);
        await sleep(15000);
    }
}
