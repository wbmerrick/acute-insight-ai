import type { Request, Response } from "express";

/** Liveness + which commit is serving (the deploy sets GIT_SHA). */
export default async function handler(_req: Request, res: Response) {
	res.json({
		status: "ok",
		timestamp: new Date().toISOString(),
		commit: (process.env.GIT_SHA ?? "unknown").slice(0, 7),
		env: process.env.LAMBDA_ROLE ? "aws" : "local",
	});
}
