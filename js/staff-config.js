/* =============================================================
   TAAZA — shared staff config
   Used by BOTH admin.html and the staff app (staff.html), so a
   password, staff member or table count changed here applies to
   both at once.
   ============================================================= */

/* ===== ACCOUNTS =====
   Owner  : OWNER_PASSWORD
   Staff  : entries in STAFF_ACCOUNTS  (type: 'waiter' | 'manager')
   ===================================================== */
var OWNER_PASSWORD   = '03402326';
var STAFF_ACCOUNTS   = [
    { name: 'Waiter 1', password: 'waiter1',  type: 'waiter'  },
    { name: 'Waiter 2', password: 'waiter2',  type: 'waiter'  },
    { name: 'Waiter 3', password: 'waiter3',  type: 'waiter'  },
    { name: 'Manager',  password: 'manager1', type: 'manager' },
    { name: 'Cezvora',  password: '9090',     type: 'manager' },
];

/* Dine-in tables are numbered 1..TAAZA_TABLE_COUNT. */
var TAAZA_TABLE_COUNT  = 6;
/* Guest rooms that can order room service. */
var TAAZA_ROOM_NUMBERS = [101, 102, 103, 104];

/* Web Push public key (safe to be public). The matching PRIVATE key
   lives only in the Vercel env var VAPID_PRIVATE_KEY. */
var TAAZA_VAPID_PUBLIC_KEY = 'BAjrEUgE62Dtb-pS7Ep_QRN8mustV13WysA-6gVFWmS2RY6QxXacREbTfJuMA212GDSemPUPk75rmzmPlRTSxV4';
