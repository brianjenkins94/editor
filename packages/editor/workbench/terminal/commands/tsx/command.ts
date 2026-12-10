import type { CommandDefinition } from "../../catalog";
import node from "../node/command";

export default {
	...node,
	"name": "tsx",
	"summary": "Run a program as node does, which runs TypeScript here."
} satisfies CommandDefinition;
