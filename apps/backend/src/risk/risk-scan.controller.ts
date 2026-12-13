// Phase H, Module 1 — re-running the detector by hand.
//
// Its own file for the same reason revenue and performance have theirs: two controllers sharing a
// path prefix with different `@AdminRoles` is a file where a reader — or the panel's role test,
// which reads these decorators — has to work out which decorator governs which route. Here the
// answer happened to be right; relying on that is how the ambiguity survives until it isn't.
//
// The scan is not dangerous: it writes signals, opens cases and touches nothing else. It is `super`
// only because it is a platform-wide job rather than one case's work, and the panel offers it
// beside the other platform-wide controls.
import { Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { AdminGuard, AdminRoles } from '../admin/admin-auth';
import { RiskService } from './risk.service';

@UseGuards(AdminGuard)
@AdminRoles('super')
@Controller('v1/admin/risk')
export class AdminRiskScanController {
  constructor(private readonly risk: RiskService) {}

  @Post('scan')
  @HttpCode(HttpStatus.OK)
  scan() {
    return this.risk.scan();
  }
}
