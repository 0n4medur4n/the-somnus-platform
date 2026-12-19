-- A receipt bound to v5 prevents removal through the version foreign key.
DELETE FROM `legal_document_versions` WHERE `id` IN (
  '01a28e12-3566-71a5-aae6-d0549e0399cd',
  '01a28e12-3568-7388-accc-77edcf475555',
  '01a28e12-3568-7388-accc-7af863d81c89',
  '01a28e12-3568-7388-accc-7c2dd0a9db88'
);
