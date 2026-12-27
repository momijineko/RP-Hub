import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function reviewed(reviews, sha, prAuthorLogin) {
    if (!sha || !prAuthorLogin) return false;
    return reviews.some(review => review.commit_id === sha && review.state === 'APPROVED'
        && (review.user?.type === 'Bot' || review.user?.login === prAuthorLogin));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { GITHUB_REPOSITORY, PR, HEAD_SHA } = process.env;
    const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/${path}`,
        '--paginate', '--slurp'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })).flat();
    for (let attempt = 0; ; attempt++) {
        const [pr] = api(`pulls/${PR}`);
        if (pr.head.sha !== HEAD_SHA || pr.draft || pr.state !== 'open') throw Error('PR changed; review the new head.');
        if (reviewed(api(`pulls/${PR}/reviews?per_page=100`), HEAD_SHA, pr.user?.login)) {
            console.log(`Approved review found for ${HEAD_SHA}`);
            break;
        }
        if (attempt === 69) throw Error('No approved review from the PR author or a bot for this SHA.');
        console.log(`Waiting for an approved review of ${HEAD_SHA}`);
        await sleep(15000);
    }
}
