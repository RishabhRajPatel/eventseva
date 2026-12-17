import { Controller, Get, Global, INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ActorInterceptor, requestIdMiddleware } from './db/actor';
import { callerTracker } from './common/caller-tracker';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import compression from 'compression';
import helmet from 'helmet';
import { AppConfig, CONFIG, loadConfig } from './config';
import { ErrorFilter } from './common/errors';
import { TrimBodyPipe } from './common/trim.pipe';
import { Db } from './db/db.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { ConsoleOtpSender, OTP_SENDER } from './auth/otp-sender';
import { Msg91OtpSender } from './auth/msg91-sender';
import { OtpService } from './auth/otp.service';
import { TokenService } from './auth/token.service';
import { MeController } from './me/me.controller';
import { CatalogController } from './catalog/catalog.controller';
import { PartnerAppGuard, PartnerController } from './partner/partner.controller';
import { VendorsController } from './vendors/vendors.controller';
import { AdminController } from './admin/admin.controller';
import { AdminGuard } from './admin/admin-auth';
import { BookingsController } from './bookings/bookings.controller';
import { PartnerBookingsController } from './bookings/partner-bookings.controller';
import { CashService } from './bookings/cash.service';
import { AdminCashController, CustomerCashController, PartnerCashController } from './bookings/cash.controller';
import { BookingsService } from './bookings/bookings.service';
import { PaymentWebhookController } from './payments/webhook.controller';
import { PaymentEventsService } from './payments/payment-events.service';
import { RefundsService } from './payments/refunds.service';
import { PublicReviewsController, SocialController } from './social/social.controller';
import { ChatController } from './chat/chat.controller';
import { PartnerHomeController } from './partner/partner-home.controller';
import { AdminOpsController } from './admin/admin-ops.controller';
import { AdminCategoriesController } from './admin/categories.controller';
import { MediaController } from './media/media.controller';
import { CloudinaryService } from './media/cloudinary.service';
import { LocalMediaService } from './media/local-media.service';
import { LocalUploadsController } from './media/local-uploads.controller';
import { ConsolePushSender, FcmPushSender, PUSH_SENDER } from './push/push-sender';
import { PushService } from './push/push.service';
import { CouponsService } from './coupons/coupons.service';
import { AdminCouponsController, CouponsController } from './coupons/coupons.controller';
import { FeaturedService } from './featured/featured.service';
import { AdminFeaturedController, PartnerFeaturedController } from './featured/featured.controller';
import { AdminExtrasController } from './admin/admin-extras.controller';
import { EngineController, PartnerAnswerFilesController } from './engine/engine.controller';
import { EngineCatalogService } from './engine/catalog.service';
import { HandoverCodes } from './engine/handover-code';
import { TripService } from './engine/trip.service';
import { ChangesService } from './engine/changes.service';
import { CheckoutService } from './engine/checkout.service';
import { AdminPackagesController, CheckoutController, PartnerBundlesController } from './engine/checkout.controller';
import { ChangesController, PartnerChangesController } from './engine/changes.controller';
import { AdminLicencesController, PartnerTripController, TripController } from './engine/trip.controller';
import { AdminResourcesController, AdminServiceConfigController, PartnerEngineCatalogController, PublicEngineServicesController } from './engine/catalog.controller';
import { EngineService } from './engine/engine.service';
import { InventoryService } from './inventory/inventory.service';
import { FulfilmentService } from './inventory/fulfilment.service';
import { StockService } from './inventory/stock.service';
import { DeliveryService } from './delivery/delivery.service';
import { DamageService } from './damage/damage.service';
import { AdminDamageController, CustomerDamageController, PartnerDamageController } from './damage/damage.controller';
import { CustomerDeliveryController, DriverController, DriverGuard, PartnerDeliveryController } from './delivery/delivery.controller';
import { AdminRentalController, PartnerInventoryController, PartnerRentalController, RentalsController } from './inventory/inventory.controller';
import { createGateway, PAYMENT_GATEWAY } from './payments/gateway';
import { InvoicesService } from './payments/invoices.service';
import { AdminInvoicesController, InvoicesController, PartnerInvoicesController } from './payments/invoices.controller';
import { AdminReportsController } from './admin/reports.controller';
import { AdminSettingsController } from './admin/settings.controller';
import { SettingsService } from './admin/settings.service';
import { PartnerAnalyticsController } from './analytics/analytics.controller';
import { FinanceService } from './finance/finance.service';
import { CommissionService } from './commission/commission.service';
import { AdminCommissionController } from './commission/commission.controller';
import { AdminLookupController } from './admin/lookup.controller';
import { DisputesService } from './disputes/disputes.service';
import { AdminDisputesController, CustomerDisputesController, PartnerDisputesController } from './disputes/disputes.controller';
import { RefundRequestsService } from './refunds/refund-requests.service';
import { RiskService } from './risk/risk.service';
import { AdminRiskController } from './risk/risk.controller';
import { AdminRiskScanController } from './risk/risk-scan.controller';
import { RevenueService } from './insights/revenue.service';
import { PerformanceService } from './insights/performance.service';
import { AdminRevenueController } from './insights/revenue.controller';
import { AdminPerformanceController } from './insights/performance.controller';
import { BroadcastsService } from './broadcasts/broadcasts.service';
import { AdminBroadcastsController, NotificationPreferencesController } from './broadcasts/broadcasts.controller';
import { AdminRefundRequestsController, CustomerRefundRequestsController, PartnerRefundRequestsController } from './refunds/refund-requests.controller';
import { PartnerFinanceController } from './finance/finance.controller';
import { RecurringExpensesController } from './finance/recurring.controller';
import { RecurringExpensesService } from './finance/recurring.service';
import { PlanningController } from './planning/planning.controller';
import { AdminInspirationController, InspirationController, SavedInspirationController, VendorCompareController } from './discovery/discovery.controller';
import { VendorViewsService } from './analytics/vendor-views.service';

@Controller()
class HealthController {
  constructor(private readonly db: Db) {}

  @Get('health')
  async health() {
    await this.db.query('SELECT 1');
    return { ok: true };
  }
}

@Global()
@Module({
  providers: [{ provide: CONFIG, useFactory: () => loadConfig() }],
  exports: [CONFIG],
})
class ConfigModule {}

@Module({
  imports: [
    ConfigModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [CONFIG],
      useFactory: (config: AppConfig) => [
        { ttl: 60_000, limit: config.rateLimitPerMin },
        /**
         * `gate`: for the handful of endpoints where the budget belongs to the **caller** rather
         * than to the address they called from — the driver typing the customer's code at the gate
         * being the one that matters. Two drivers sharing a lorry's hotspot, or a whole fleet behind
         * one carrier NAT, are one IP; keyed that way, the first driver to arrive spends the budget
         * and the second is locked out of a gate they are standing at.
         *
         * Keyed on the bearer token (hashed — the raw token must not become a storage key), so each
         * logged-in driver gets their own. No token means nothing to key on: an unauthenticated
         * caller falls back to the address, which is what the OTP endpoints want anyway.
         *
         * `default` still applies on top. This narrows, it never widens.
         */
        {
          name: 'gate',
          ttl: 60_000,
          limit: config.rateLimitPerMin,
          getTracker: callerTracker,
        },
      ],
    }),
  ],
  controllers: [
    HealthController,
    AuthController,
    MeController,
    CatalogController,
    PartnerController,
    VendorsController,
    AdminController,
    BookingsController,
    PartnerBookingsController,
    PaymentWebhookController,
    PublicReviewsController,
    SocialController,
    ChatController,
    PartnerHomeController,
    PartnerAnalyticsController,
    PartnerFinanceController,
    RecurringExpensesController,
    AdminCommissionController,
    AdminLookupController,
    AdminDisputesController,
    CustomerDisputesController,
    PartnerDisputesController,
    AdminBroadcastsController,
    NotificationPreferencesController,
    AdminRevenueController,
    AdminPerformanceController,
    AdminRiskController,
    AdminRiskScanController,
    AdminRefundRequestsController,
    CustomerRefundRequestsController,
    PartnerRefundRequestsController,
    PlanningController,
    VendorCompareController,
    InspirationController,
    SavedInspirationController,
    AdminInspirationController,
    AdminOpsController,
    AdminCategoriesController,
    CouponsController,
    AdminCouponsController,
    PartnerFeaturedController,
    AdminFeaturedController,
    AdminExtrasController,
    MediaController,
    LocalUploadsController,
    EngineController,
    PartnerAnswerFilesController,
    PartnerEngineCatalogController,
    PublicEngineServicesController,
    AdminResourcesController,
    AdminServiceConfigController,
    PartnerTripController,
    TripController,
    AdminLicencesController,
    ChangesController,
    PartnerChangesController,
    PartnerBundlesController,
    CheckoutController,
    AdminPackagesController,
    InvoicesController,
    PartnerInvoicesController,
    AdminInvoicesController,
    AdminReportsController,
    AdminSettingsController,
    PartnerInventoryController,
    PartnerDeliveryController,
    PartnerDamageController,
    CustomerDamageController,
    AdminDamageController,
    DriverController,
    CustomerDeliveryController,
    PartnerRentalController,
    RentalsController,
    AdminRentalController,
    PartnerCashController,
    CustomerCashController,
    AdminCashController,
  ],
  providers: [
    {
      provide: OTP_SENDER,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => (config.msg91 ? new Msg91OtpSender(config.msg91) : new ConsoleOtpSender()),
    },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: ActorInterceptor },
    Db,
    SettingsService,
    OtpService,
    TokenService,
    AuthGuard,
    PartnerAppGuard,
    AdminGuard,
    BookingsService,
    CashService,
    EngineService,
    EngineCatalogService,
    TripService,
    HandoverCodes,
    ChangesService,
    CheckoutService,
    InvoicesService,
    InventoryService,
    FulfilmentService,
    StockService,
    DeliveryService,
    DamageService,
    FinanceService,
    RecurringExpensesService,
    CommissionService,
    DisputesService,
    RefundRequestsService,
    RiskService,
    RevenueService,
    BroadcastsService,
    PerformanceService,
    DriverGuard,
    RefundsService,
    PaymentEventsService,
    // While developing, uploads are written to this server's disk; everything that injects
    // CloudinaryService gets the local one instead, with the same surface.
    {
      provide: CloudinaryService,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => (config.mediaStorage === 'local' ? new LocalMediaService(config) : new CloudinaryService(config)),
    },
    { provide: LocalMediaService, inject: [CloudinaryService], useFactory: (c: CloudinaryService) => c as LocalMediaService },
    PushService,
    VendorViewsService,
    CouponsService,
    FeaturedService,
    {
      provide: PUSH_SENDER,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => (config.firebase ? new FcmPushSender(config.firebase) : new ConsolePushSender()),
    },
    { provide: PAYMENT_GATEWAY, inject: [CONFIG], useFactory: createGateway },
  ],
})
export class AppModule {}

/** Shared by main.ts and the tests so both run the same middleware and validation. */
export function configureApp(app: INestApplication) {
  const config = app.get<AppConfig>(CONFIG);
  // Behind a load balancer, req.ip must be the user's IP (from X-Forwarded-For), not the proxy's.
  if (config.trustProxy > 0) app.getHttpAdapter().getInstance().set('trust proxy', config.trustProxy);
  // Every request gets an X-Request-Id to trace it through bookings, payments and logs.
  app.use(requestIdMiddleware);
  app.use(helmet());
  // Personal answers (bookings, chats, phone numbers) must never sit in a shared cache or a proxy.
  // Public catalogue routes replace this with their own Cache-Control (see PublicCache).
  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // gzip for JSON over ~1 KB: vendor lists and chats are 5–10× smaller on mobile data.
  app.use(compression({ threshold: 1024 }));
  app.useGlobalPipes(new TrimBodyPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
  return app;
}
