// Pure filtering: keep job identities and input order; callers own sorting and selection.
export function filterBuildHistory(jobs, query = '') {
  const needle = query.trim().toLowerCase();
  return jobs.filter(job => !needle || [job.manifest?.name, job.prompt, job.provider]
    .some(value => typeof value === 'string' && value.toLowerCase().includes(needle)));
}
