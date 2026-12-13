import { createApp } from "../../../src";
import { health } from "../../../src/ops";
import { createUsersService, type UsersRepository } from "./features/users/users.service";
import { usersRoutes } from "./features/users/users.routes";

export interface AppDependencies {
  users: UsersRepository;
  nextId: () => string;
  ready?: () => boolean;
}

/** The composition root: every dependency and feature is visible here. */
export function buildApp(dependencies: AppDependencies) {
  const users = createUsersService(dependencies.users, dependencies.nextId);
  return createApp()
    .use(health(dependencies.ready ?? (() => true)))
    .use(usersRoutes(users));
}

export type App = ReturnType<typeof buildApp>;
