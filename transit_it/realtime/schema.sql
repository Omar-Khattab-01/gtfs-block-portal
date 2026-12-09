CREATE TABLE IF NOT EXISTS rt_state (
  service_date TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(service_date,bucket)
);
CREATE TABLE IF NOT EXISTS rt_meta (id TEXT PRIMARY KEY,payload TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rt_vehicles (bucket INTEGER PRIMARY KEY,payload TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rt_outings (outing_id TEXT PRIMARY KEY,vehicle_id TEXT NOT NULL,start_date TEXT NOT NULL,end_date TEXT NOT NULL,payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS rt_outings_dates ON rt_outings(end_date,start_date);
CREATE INDEX IF NOT EXISTS rt_outings_vehicle ON rt_outings(vehicle_id,end_date);
CREATE TABLE IF NOT EXISTS rt_profiles (id TEXT PRIMARY KEY,payload TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rt_profiles_used ON rt_profiles(updated_at);
CREATE TABLE IF NOT EXISTS rt_lock (id INTEGER PRIMARY KEY,until_at INTEGER NOT NULL);
INSERT OR IGNORE INTO rt_lock VALUES (1,0);
INSERT OR IGNORE INTO rt_lock VALUES (2,0);
