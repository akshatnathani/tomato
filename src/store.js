import { DatabaseSync } from "node:sqlite";

export function store(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS actors(
      id TEXT PRIMARY KEY, role TEXT NOT NULL, capacity INTEGER, lat REAL, lng REAL, seen INTEGER
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS geo USING rtree(id,minLat,maxLat,minLng,maxLng);
    CREATE TRIGGER IF NOT EXISTS update_geo AFTER UPDATE OF seen ON actors BEGIN
      INSERT OR REPLACE INTO geo VALUES(new.rowid,new.lat,new.lat,new.lng,new.lng);
    END;
    CREATE TABLE IF NOT EXISTS orders(
      id TEXT PRIMARY KEY, customer_id TEXT REFERENCES actors, restaurant_id TEXT REFERENCES actors,
      rider_id TEXT REFERENCES actors, status TEXT NOT NULL, total INTEGER NOT NULL,
      lat REAL NOT NULL, lng REAL NOT NULL, paid INTEGER DEFAULT 0,
      created INTEGER, changed INTEGER, idem TEXT, request TEXT, UNIQUE(customer_id,idem)
    );
    CREATE INDEX IF NOT EXISTS load ON orders(rider_id,status);
    CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY,order_id TEXT UNIQUE REFERENCES orders);
    CREATE TABLE IF NOT EXISTS jobs(order_id TEXT PRIMARY KEY REFERENCES orders,due INTEGER);
    CREATE INDEX IF NOT EXISTS scheduled ON jobs(due);
    CREATE TABLE IF NOT EXISTS offers(
      offer_id TEXT PRIMARY KEY,order_id TEXT REFERENCES orders,rider_id TEXT REFERENCES actors,
      expires INTEGER, state TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_offer ON offers(order_id) WHERE state IN ('pending','accepted');
    CREATE INDEX IF NOT EXISTS held ON offers(rider_id,state,expires);
    CREATE INDEX IF NOT EXISTS attempts ON offers(order_id,rider_id,expires);
  `);
  const cache = new Map();
  function statement(sql) {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  }
  return {
    get: (sql, ...args) => statement(sql).get(...args),
    all: (sql, ...args) => statement(sql).all(...args),
    run: (sql, ...args) => statement(sql).run(...args),
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    close: () => db.close(),
  };
}
