-- Publish the approved health-data consent for all four locales as version 5.
-- Copy version 4 verbatim after its draft paragraph. Keep its receipts and text.
INSERT INTO `legal_document_versions` (`id`, `legal_document_id`, `version`, `locale`, `content`)
SELECT
  CASE draft.`locale`
    WHEN 'es' THEN '01a28e12-3566-71a5-aae6-d0549e0399cd'
    WHEN 'en' THEN '01a28e12-3568-7388-accc-77edcf475555'
    WHEN 'ca' THEN '01a28e12-3568-7388-accc-7af863d81c89'
    WHEN 'fr' THEN '01a28e12-3568-7388-accc-7c2dd0a9db88'
  END,
  draft.`legal_document_id`, 5, draft.`locale`,
  TRIM(LEADING CHAR(10) FROM TRIM(LEADING CHAR(13) FROM
    SUBSTRING(draft.`content`, LOCATE(CHAR(10), draft.`content`) + 1)))
FROM `legal_document_versions` AS draft
WHERE draft.`id` IN (
  '019fe7a0-0021-7000-8000-000000000021',
  '019fe7a0-0022-7000-8000-000000000022',
  '019fe7a0-0023-7000-8000-000000000023',
  '019fe7a0-0024-7000-8000-000000000024'
) AND NOT EXISTS (
  SELECT 1 FROM `legal_document_versions` AS published
  WHERE published.`legal_document_id` = draft.`legal_document_id`
    AND published.`locale` = draft.`locale`
    AND published.`version` = 5
);
