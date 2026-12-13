import { buildApp } from "./app";
import { createMemoryUsers } from "./infrastructure/memory-users";

export default {
  profile: "memory",
  app: buildApp({ users: createMemoryUsers(), nextId: crypto.randomUUID }),
  nodes: [
    { id: "users.service", kind: "service", file: "src/features/users/users.service.ts" },
    { id: "users.repo", kind: "port" },
    { id: "memory", kind: "adapter", file: "src/infrastructure/memory-users.ts" },
  ],
  edges: [
    { from: "users.create", to: "users.service", kind: "calls" },
    { from: "users.show", to: "users.service", kind: "calls" },
    { from: "users.service", to: "users.repo", kind: "uses" },
    { from: "memory", to: "users.repo", kind: "implements" },
  ],
};
