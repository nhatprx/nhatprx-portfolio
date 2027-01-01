// The commit that is being built, for the git commands of the terminal. There is no .git in the build, so this asks GitHub.
const project = process.env.REPOSITORY || 'nhatprx/nhatprx-portfolio', branch = process.env.BRANCH || 'main'
let sha = 'unknown', message = 'unknown'
try {
  const res = await fetch(`https://api.github.com/repos/${project}/commits/${branch}`, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'build' } })
  const body = await res.json()
  if (!res.ok) throw new Error(body.message)
  sha = body.sha
  message = body.commit.message.split('\n')[0]
} catch (err) {
  console.error('GitHub does not say which commit this is:', err.message)
}
console.log(`PROJECT=${project}
BRANCH=${branch}
COMMIT_SHA=${sha}
COMMIT_SHORT=${sha.slice(0, 7)}
COMMIT_MESSAGE=${message}
DEPLOYED_AT=${new Date().toISOString().replace(/\.\d+Z/, 'Z')}`)
