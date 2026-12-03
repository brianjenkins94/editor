import type { Ledger } from "@brianjenkins94/util/silo/ledger";
import type * as vscodeApi from "vscode";
import { ledgerDir } from "@brianjenkins94/util/silo/layout";
import { parseLedger } from "@brianjenkins94/util/silo/ledger";

export interface ReadLedger { "files": [string, string][]; "ledger": Ledger }

export async function readLedger(vscode: typeof vscodeApi, root: string): Promise<ReadLedger> {
	const folder = vscode.Uri.file(`${root}/${ledgerDir()}`);
	const decoder = new TextDecoder();
	const names = await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).then((entries) => entries.filter(([name, type]) => type === vscode.FileType.File && name.endsWith(".json")).map(([name]) => name).toSorted(), () => []);
	const files = (await Promise.all(names.map(async (name): Promise<[string, string][]> => Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, name))).then((bytes) => [[`${ledgerDir()}/${name}`, decoder.decode(bytes)]], () => [])))).flat();

	return { "files": files, "ledger": parseLedger(files) };
}

export const ledgerGlob = (): string => `${ledgerDir()}/*.json`;
