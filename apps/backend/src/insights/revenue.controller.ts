// Phase H, Module 2 — the platform revenue dashboard over HTTP.
//
// Finance's, and nobody else's: it is EventSeva's own P&L, and it carries figures — what vendors
// are owed, what was collected, what the commission came to — that no other role needs to do their
// job.
//
// Nothing here takes a number from the caller. Every figure is derived inside the query from
// records that already exist, so there is no path by which a client can tell this endpoint what
// the revenue was.
//
// **One controller per role.** Revenue and vendor performance started life in one file, which
// meant two `@Get()` routes at the same empty path with different `@AdminRoles` — and the panel's
// role test, which reads these decorators to check the menu agrees with the server, could not tell
// which belonged to which. It read the first and concluded that support could not open the
// performance page. The test was right: a file that needs a comment to say which decorator applies
// to which route is a file that will eventually be read wrong by a person too.
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { RangeQuery } from '../common/date-range';
import { AdminGuard, AdminRoles } from '../admin/admin-auth';
import { RevenueService } from './revenue.service';

@UseGuards(AdminGuard)
@AdminRoles('finance')
@Controller('v1/admin/revenue')
export class AdminRevenueController {
  constructor(private readonly revenue: RevenueService) {}

  @Get()
  summary(@Query() q: RangeQuery) {
    return this.revenue.summary(q);
  }
}
