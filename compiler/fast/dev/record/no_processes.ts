function none(): never {
	throw new Error("recording: nothing is run");
}
export const exec = none;
export const execFile = none;
export const execFileSync = none;
export const execSync = none;
export const fork = none;
export const spawn = none;
export const spawnSync = none;
export default { exec, execFile, execFileSync, execSync, fork, spawn, spawnSync };
