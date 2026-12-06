-- Down migration for 0006_legal_v5_emergency_place: removes the privacy v5 and
-- health-data v4 versions. Receipts given against them must be erased first.
DELETE FROM `legal_document_versions` WHERE `id` IN (
  '019fe7a0-001d-7000-8000-00000000001d',
  '019fe7a0-001e-7000-8000-00000000001e',
  '019fe7a0-001f-7000-8000-00000000001f',
  '019fe7a0-0020-7000-8000-000000000020',
  '019fe7a0-0021-7000-8000-000000000021',
  '019fe7a0-0022-7000-8000-000000000022',
  '019fe7a0-0023-7000-8000-000000000023',
  '019fe7a0-0024-7000-8000-000000000024'
);
