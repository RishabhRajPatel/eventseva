// Phase H, Module 1 — fraud detection over HTTP.
//
// `support` and `finance` reach all of it: a fraud case is usually about a person's behaviour
// (support) or about money moving oddly (finance), and in practice the two read each other's. A
// `verifier` does KYC and has no business in an investigation; `super` passes everything, as
// everywhere else.
//
// Re-running the detector is a `super`-only action and lives in `risk-scan.controller.ts`, which
// explains why it is a file of its own.
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { CASE_STATUSES, CaseStatus, RiskService } from './risk.service';
import { RISK_RULES, type SubjectKind } from './risk.rules';

const RULE_NAMES = RISK_RULES.map((r) => r.rule);
const SUBJECTS = ['user', 'vendor'] as const;

class SubjectsQuery {
  @IsOptional() @IsIn(SUBJECTS as readonly string[]) kind?: SubjectKind;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) minScore?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class SignalsQuery {
  @IsOptional() @IsIn(SUBJECTS as readonly string[]) kind?: SubjectKind;
  @IsOptional() @IsUUID() subjectId?: string;
  @IsOptional() @IsIn(RULE_NAMES) rule?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class CasesQuery {
  @IsOptional() @IsIn(CASE_STATUSES as readonly string[]) status?: CaseStatus;
  @IsOptional() @IsIn(SUBJECTS as readonly string[]) kind?: SubjectKind;
  @IsOptional() @IsUUID() assignedTo?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() live?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class AssignDto {
  @IsUUID() adminId: string;
}

class NoteDto {
  @IsString() @Length(3, 4000) note: string;
}

@UseGuards(AdminGuard)
@AdminRoles('support', 'finance')
@Controller('v1/admin/risk')
export class AdminRiskController {
  constructor(private readonly risk: RiskService) {}

  /** The catalogue: every rule, its weight, its window and when it fires. */
  @Get('rules')
  rules() {
    return this.risk.rules();
  }

  /** The suspicious-activity list — subjects with live signals, highest score first. */
  @Get('subjects')
  subjects(@Query() q: SubjectsQuery) {
    return this.risk.subjects(q);
  }

  /** Alert history: individual signals, newest first. */
  @Get('signals')
  signals(@Query() q: SignalsQuery) {
    return this.risk.signals(q);
  }

  @Get('cases')
  cases(@Query() q: CasesQuery) {
    return this.risk.cases(q);
  }

  @Get('cases/:id')
  caseFile(@Param('id', ParseUUIDPipe) id: string) {
    return this.risk.caseFile(id);
  }

  @Post('cases/:id/assign')
  @HttpCode(HttpStatus.OK)
  assign(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: AssignDto) {
    return this.risk.assign(admin.adminId, id, body.adminId);
  }

  @Post('cases/:id/note')
  @HttpCode(HttpStatus.OK)
  note(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: NoteDto) {
    return this.risk.note(admin.adminId, id, body.note);
  }

  @Post('cases/:id/investigate')
  @HttpCode(HttpStatus.OK)
  investigate(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.risk.investigate(admin.adminId, id);
  }

  /** Closed as nothing. The signals stay on the record. */
  @Post('cases/:id/clear')
  @HttpCode(HttpStatus.OK)
  clear(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: NoteDto) {
    return this.risk.clear(admin.adminId, id, body.note);
  }

  /**
   * Closed as acted on. **This records a decision and carries nothing out** — blocking a customer
   * or suspending a vendor happens on its own route, with its own role and its own step-up.
   */
  @Post('cases/:id/action-taken')
  @HttpCode(HttpStatus.OK)
  actionTaken(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: NoteDto) {
    return this.risk.actionTaken(admin.adminId, id, body.note);
  }
}
