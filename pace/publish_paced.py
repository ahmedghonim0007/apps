"""Publish a few queued reels per scheduled run, rotating sections.

Runs in GitHub Actions every five minutes. Reads pace/queue.json, appends the
clips whose section is least represented in the tail of the live index, and
uploads the new reels.json to the reels-index release.
"""
import collections, json, os, sys, time, urllib.request

REPO = 'ahmedghonim0007/apps'
TOKEN = os.environ['GITHUB_TOKEN']
API = f'https://api.github.com/repos/{REPO}'
PER_RUN = int(os.environ.get('PER_RUN', '3'))
QUEUE = os.path.join(os.path.dirname(__file__), 'queue.json')


def api(path, method='GET', data=None, raw=False, ctype='application/json'):
    req = urllib.request.Request(f'{API}{path}', method=method,
                                 data=data,
                                 headers={'Authorization': f'token {TOKEN}',
                                          'Accept': 'application/vnd.github+json',
                                          'Content-Type': ctype,
                                          'User-Agent': 'pace'})
    with urllib.request.urlopen(req, timeout=60) as r:
        body = r.read()
    return body if raw else json.loads(body or b'{}')


def release_id(tag='reels-index'):
    return api(f'/releases/tags/{tag}')['id']


def current_index(rid):
    for a in api(f'/releases/{rid}/assets'):
        if a['name'] == 'reels.json':
            with urllib.request.urlopen(a['browser_download_url'], timeout=60) as r:
                return json.loads(r.read().decode('utf-8'))
    return []


def upload(rid, idx):
    for a in api(f'/releases/{rid}/assets'):
        if a['name'] == 'reels.json':
            api(f'/releases/assets/{a["id"]}', method='DELETE')
    body = json.dumps(idx, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    api(f'/releases/{rid}/assets?name=reels.json', method='POST', data=body,
        ctype='application/json')


def main():
    queue = json.load(open(QUEUE, encoding='utf-8')) if os.path.exists(QUEUE) else []
    if not queue:
        print('queue empty; nothing to publish')
        return 0
    rid = release_id()
    idx = current_index(rid)
    live_ids = {r.get('id') for r in idx}
    queue = [q for q in queue if q.get('id') not in live_ids]
    if not queue:
        print('queue holds only clips already live; nothing to publish')
        json.dump([], open(QUEUE, 'w', encoding='utf-8'), ensure_ascii=False)
        return 0
    picked = []
    for _ in range(min(PER_RUN, len(queue))):
        tail = collections.Counter(r.get('section', 'توعية') for r in (idx + picked)[-12:])
        k = min(range(len(queue)), key=lambda j: (tail.get(queue[j].get('section'), 0), j))
        picked.append(queue.pop(k))
    idx.extend(picked)
    upload(rid, idx)
    json.dump(queue, open(QUEUE, 'w', encoding='utf-8'), ensure_ascii=False)
    print('published', len(picked), [(p['id'], p.get('section')) for p in picked])
    print('index now', len(idx), 'queue left', len(queue))
    return 0


if __name__ == '__main__':
    sys.exit(main())
