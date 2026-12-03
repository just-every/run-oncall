import { createFileRoute } from "@tanstack/react-router";
import { installationName } from "../identity";
import { LocalDoor } from "../landing/LocalDoor";

export const Route = createFileRoute("/signin/local")({
  head: () => ({ meta: [{ title: installationName() }] }),
  component: LocalDoor,
});
