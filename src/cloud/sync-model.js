// Pure reconciliation: never overwrite a divergent record automatically.
export function reconcile(local, remote, base, equal = (a,b) => JSON.stringify(a) === JSON.stringify(b)) {
  if (equal(local, remote)) return 'unchanged';
  if (base === undefined) return local == null ? 'pull' : remote == null ? 'push' : 'conflict';
  if (equal(local, base)) return 'pull';
  if (equal(remote, base)) return 'push';
  return 'conflict';
}
export function syncScope(userId, workspaceId) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(userId) || !uuid.test(workspaceId)) throw Error('Escopo inválido');
  return userId.toLowerCase() + ':' + workspaceId.toLowerCase();
}
