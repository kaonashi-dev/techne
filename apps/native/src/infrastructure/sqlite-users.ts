import type { Database } from "bun:sqlite";
import type { User, UsersRepository } from "../features/users/users.service";

export function sqliteUsers(db: Database): UsersRepository {
  db.run("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  const find = db.query<User, [string]>("SELECT id,name FROM users WHERE id=?");
  const save = db.query("INSERT INTO users(id,name) VALUES (?,?)");
  return {
    find: (id) => find.get(id) ?? undefined,
    save: (user) => {
      save.run(user.id, user.name);
    },
  };
}
