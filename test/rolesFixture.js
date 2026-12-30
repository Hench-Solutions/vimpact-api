/**
 * Sample roles and pages for the tests, as they were first set up in the
 * database. Each string is the VALUES list of an INSERT, in column order.
 */
export const PAGE_ROWS = `
('dashboard',        'Dashboard',       'Dashboard',      '/dashboard',       NULL,                                 10, 0, 0),
('gatepass.review',  'Gate Pass',       'Review Queue',   '/gatepass/review', 'OCR review and sign-off',           20, 1, 0),
('gatepass.entries', 'Gate Pass',       'All Entries',    '/gatepass/all',    'Browse and open gate passes',       30, 0, 0),
('gatepass.missed',  'Gate Pass',       'Missed Gate Pass', '/gatepass/missed', 'Purchase invoices with no gate pass', 35, 0, 0),
('users.list',       'User Management', 'Users',          '/users',           'Manage staff and guards',           40, 0, 1),
('users.roles',      'User Management', 'Roles & Pages',  '/users/roles',     'Choose which pages each role sees', 50, 0, 1),
('dispatch.labels',  'Dispatch',        'Label Printing', '/dispatch/labels', 'Print box labels from Excel',       60, 0, 0),
('stock.entry',      'Stock',           'Stock Entries: Add', '/stock', 'View and add stock entries (includes viewing)', 62, 0, 0),
('stock.view',       'Stock',           'Stock Entries: View', '/stock', 'View stock entries', 63, 0, 0),
('stock.masters',    'Stock',           'Stock Masters',        '/stock/masters','Groups, items and units', 64, 0, 1),
('data.uploads',     'Data Uploads',    'Data Uploads',   '/data-uploads',    'Upload bank, Flipkart, invoice, voucher and stock files', 65, 0, 0),
('reports.mis',      'Managerial Reports', 'Invoice Reconciliation',    '/reports/mis',     'Management reports',                70, 0, 0),
('reports.purchases', 'Managerial Reports', 'Purchase Vouchers', '/reports/purchases', 'Every uploaded purchase voucher', 80, 0, 0),
('reports.receipts', 'Managerial Reports', 'Receipt Check', '/reports/receipts', 'Paid invoices checked against their receipts', 90, 0, 0),
('reports.operational', 'Operational Reports', 'Invoice Reconciliation', '/reports/pending', 'Overdue IRNs and payments',    95, 0, 0)
`;

export const ROLE_ROWS = `
('Admin',       'Admin',        'office', 1),
('SuperAdmin',  'Super Admin',  'office', 1),
('OfficeStaff', 'Office Staff', 'office', 0),
('Despatch',    'Dispatch',     'office', 0),
('Guard',       'Guard',        'guard',  1)
`;

// Admin's pages are set like any role's; Super Admin needs none.
export const ROLE_PAGE_ROWS = `
('Admin',       'dashboard'),
('Admin',       'gatepass.review'),
('Admin',       'gatepass.entries'),
('Admin',       'gatepass.missed'),
('Admin',       'users.list'),
('Admin',       'users.roles'),
('Admin',       'dispatch.labels'),
('Admin',       'stock.entry'),
('Admin',       'stock.view'),
('Admin',       'stock.masters'),
('Admin',       'data.uploads'),
('Admin',       'reports.mis'),
('Admin',       'reports.purchases'),
('Admin',       'reports.receipts'),
('Admin',       'reports.operational'),
('OfficeStaff', 'dashboard'),
('OfficeStaff', 'gatepass.review'),
('OfficeStaff', 'gatepass.entries'),
('OfficeStaff', 'gatepass.missed'),
('OfficeStaff', 'dispatch.labels'),
('OfficeStaff', 'stock.entry'),
('OfficeStaff', 'stock.view'),
('OfficeStaff', 'reports.operational'),
('Despatch',    'dispatch.labels')
`;
