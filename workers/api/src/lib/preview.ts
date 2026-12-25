import type { Env } from "./env";

interface PreviewProject {
  id: string;
  artist_id: string;
  github_repo: string;
  release_tag: string | null;
  status: string;
  bundle_cid: string | null;
}

// Only the route's validated token hash is client-supplied. Resolve the release
// and owner together so a caller cannot select another bundle or storage key.
export async function enqueuePreview(
  env: Pick<Env, "DB" | "RENDER_QUEUE">,
  slug: string,
  { token_hash: tokenHash }: { token_hash: string },
  userId: string,
  role?: string
) {
  const project = await env.DB.prepare(
    `SELECT id, artist_id, github_repo, release_tag, status, bundle_cid
     FROM projects WHERE slug = ?`
  ).bind(slug).first<PreviewProject>();
  if (!project) return { ok: false, status: 404, error: "not_found" } as const;
  if (project.artist_id !== userId && role !== "curator" && role !== "steward") {
    return { ok: false, status: 403, error: "forbidden" } as const;
  }

  // Matches the renderer input filter. IPFS resolution remains a separate step.
  const cid = project.bundle_cid;
  if (!["approved", "live", "sold_out"].includes(project.status) ||
      !cid || !/^[A-Za-z0-9]{10,120}$/.test(cid)) {
    return { ok: false, status: 409, error: "bundle_unavailable" } as const;
  }
  const key = `previews/${slug}/${tokenHash}.png`;
  await env.RENDER_QUEUE.send({
    type: "preview",
    project_id: project.id,
    slug,
    cid,
    repo: project.github_repo,
    tag: project.release_tag,
    token_hash: tokenHash,
    r2_key: key,
    requested_by: userId,
  });
  return { ok: true, projectId: project.id, key } as const;
}
