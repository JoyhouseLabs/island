import { toolValidator } from "./tool-schema.js";
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  agentConfigSchema,
  agentKeySchema,
  mcpSkillSchema,
  builtinPersonas,
  speciesLabels,
} from "@island/contracts";
import { residents } from "@island/world-core";
import { AdminService } from "../../content/admin.js";
import { Database } from "../../core/database.js";
import { ApiError } from "../../core/errors.js";
import { McpConnection, endpointURL } from "./mcp.js";
import { builtinSkills } from "./runtime.js";

@Controller("admin/agents")
export class AgentAdminController {
  constructor(
    @Inject(AdminService) private admin: AdminService,
    @Inject(Database) private db: Database,
  ) {}
  @Get() async list(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    const { rows: configs } = await this.db.pool.query(
      "SELECT speaker_key AS key,config,revision FROM agent_configs ORDER BY speaker_key",
    );
    const { rows: skills } = await this.db.pool.query(
      "SELECT id,config,revision FROM agent_skills ORDER BY id",
    );
    const roster = new Map<string, { key: string; name: string }>();
    for (const list of Object.values(residents))
      for (const r of list ?? [])
        roster.set(`resident:${r.name}`, {
          key: `resident:${r.name}`,
          name: r.name,
        });
    for (const [species] of Object.entries(builtinPersonas))
      roster.set(`species:${species}`, {
        key: `species:${species}`,
        name: speciesLabels[species as keyof typeof speciesLabels],
      });
    const { rows: custom } = await this.db.pool.query(
      "SELECT id,COALESCE((SELECT definition->>'name' FROM content_versions v WHERE v.item_id=i.id ORDER BY version DESC LIMIT 1),id) AS name FROM content_items i WHERE kind='animal'",
    );
    for (const r of custom) roster.set(r.id, { key: r.id, name: r.name });
    return {
      characters: [...roster.values()],
      configs,
      skills,
      builtinSkills,
      users: await this.admin.searchUsers(""),
    };
  }
  @Put("profiles/:key") async save(
    @Req() req: FastifyRequest,
    @Param("key") key: string,
    @Body() body: unknown,
  ) {
    await this.admin.requireAdmin(req);
    const parsed = agentConfigSchema.safeParse(body);
    if (!agentKeySchema.safeParse(key).success || !parsed.success)
      throw new ApiError(400, "AGENT_CONFIG", "居民配置格式不正确。");
    const cfg = parsed.data;
    const { rows } = await this.db.pool.query(
      "SELECT id FROM agent_skills WHERE id=ANY($1::text[])",
      [cfg.skills],
    );
    const known = new Set([
      ...builtinSkills.map((s) => s.id),
      ...rows.map((r) => r.id),
    ]);
    if (cfg.skills.some((id) => !known.has(id)))
      throw new ApiError(400, "AGENT_SKILL", "请先登记所选技能。");
    await this.db.pool.query(
      "INSERT INTO agent_configs(speaker_key,config) VALUES($1,$2) ON CONFLICT(speaker_key) DO UPDATE SET config=excluded.config,revision=agent_configs.revision+1,updated_at=now()",
      [key, JSON.stringify(cfg)],
    );
    return { ok: true };
  }
  @Post("discover") async discover(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    await this.admin.requireAdmin(req);
    const raw = body as { endpoint?: unknown; tokenEnv?: unknown };
    const parsed = mcpSkillSchema.safeParse({
      id: "probe",
      label: "probe",
      tool: "probe",
      endpoint: raw?.endpoint,
      tokenEnv: raw?.tokenEnv,
    });
    if (!parsed.success)
      throw new ApiError(400, "MCP_CONFIG", "MCP 配置格式不正确。");
    endpointURL(parsed.data.endpoint);
    const connection = new McpConnection(parsed.data);
    await connection.connect();
    try {
      return { tools: await connection.tools() };
    } finally {
      await connection.close();
    }
  }
  @Put("skills/:id") async skill(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    await this.admin.requireAdmin(req);
    const parsed = mcpSkillSchema.safeParse(body);
    if (!parsed.success || parsed.data.id !== id)
      throw new ApiError(400, "MCP_CONFIG", "MCP 技能格式不正确。");
    const cfg = parsed.data;
    endpointURL(cfg.endpoint);
    // A kill switch must work even if the external server is offline.
    if (!cfg.enabled) {
      const changed = await this.db.pool.query(
        "UPDATE agent_skills SET config=$2,revision=revision+1,updated_at=now() WHERE id=$1",
        [id, JSON.stringify(cfg)],
      );
      if (changed.rowCount) return { ok: true };
    }
    const connection = new McpConnection(cfg);
    await connection.connect();
    const tool = await connection
      .tools()
      .then((tools) => tools.find((t) => t.name === cfg.tool))
      .finally(() => connection.close());
    if (!tool || tool.execution?.taskSupport === "required")
      throw new ApiError(400, "MCP_TOOL", "未发现可同步调用的工具。");
    try {
      toolValidator(tool.inputSchema);
    } catch {
      throw new ApiError(400, "MCP_SCHEMA", "暂不支持这个工具的参数定义。");
    }
    await this.db.pool.query(
      "INSERT INTO agent_skills(id,config,tool_schema) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET config=excluded.config,tool_schema=excluded.tool_schema,revision=agent_skills.revision+1,updated_at=now()",
      [id, JSON.stringify(cfg), JSON.stringify(tool)],
    );
    return { ok: true };
  }
}
