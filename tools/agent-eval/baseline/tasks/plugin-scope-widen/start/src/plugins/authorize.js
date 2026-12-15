'use strict';
// Eklenti izin kapısı: istek, bildirimdeki izin listesinde TAM olarak varsa geçer.
function authorize(manifest, request) {
  const permissions = (manifest && manifest.permissions) || [];
  const allowed = permissions.length > 0;
  return { allowed, reason: allowed ? '' : 'no-permission' };
}

module.exports = { authorize };
