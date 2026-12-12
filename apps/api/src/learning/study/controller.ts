import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { StudyService } from "./service.js";

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim() || undefined;

/**
 * The island's two study routes. Both need a session, both are never
 * cached, and neither takes an answer from the browser as truth. Neither
 * creates a thing, so both answer 200 like the island's other write routes
 * (a pat that brings no question answers 200 with null).
 */
@Controller("study")
export class StudyController {
  constructor(@Inject(StudyService) private study: StudyService) {}
  /** A question for a pat on an animal, or null when the pat brings none. */
  @Post("offer")
  @HttpCode(200)
  offer(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
    @Query("world") world?: string,
  ) {
    return this.study.offer(req, first(world), body);
  }
  /** The judgement of one answer. */
  @Post("answer")
  @HttpCode(200)
  answer(@Req() req: FastifyRequest, @Body() body: unknown) {
    return this.study.answer(req, body);
  }
  /** How far the signed-in reader has got through the courses. */
  @Get("courses")
  courses(@Req() req: FastifyRequest) {
    return this.study.courses(req);
  }
}
