/**
 * Sample roles and pages for the tests, as they were first set up in the
 * database. Each string is the VALUES list of an INSERT, in column order.
 */
export const PAGE_ROWS = `
('dashboard',        'Dashboard',       'Dashboard',      '/dashboard',       NULL,                                 10, 0, 0),
('gatepass.review',  'Gate Pass',       'Review Queue',   '/gatepass/review', 'OCR review and sign-off',           20, 1, 0),
('gatepass.entries', 'Gate Pass',       'All Entries',    '/gatepass/all',    'Browse and open gate passes',       30, 0, 0),
('users.list',       'User Management', 'Users',          '/users',           'Manage staff and guards',           40, 0, 1),
('users.roles',      'User Management', 'Roles & Pages',  '/users/roles',     'Choose which pages each role sees', 50, 0, 1),
('dispatch.labels',  'Dispatch',        'Label Printing', '/dispatch/labels', 'Print box labels from Excel',       60, 0, 0),
('reports.mis',      'Reports',         'MIS Reports',    '/reports/mis',     'Management reports',                70, 1, 0)
`;

export const ROLE_ROWS = `
('Admin',       'Admin',        'office', 1),
('OfficeStaff', 'Office Staff', 'office', 0),
('Despatch',    'Dispatch',     'office', 0),
('Guard',       'Guard',        'guard',  1)
`;

export const ROLE_PAGE_ROWS = `
('OfficeStaff', 'dashboard'),
('OfficeStaff', 'gatepass.review'),
('OfficeStaff', 'gatepass.entries'),
('OfficeStaff', 'dispatch.labels'),
('Despatch',    'dispatch.labels')
`;
