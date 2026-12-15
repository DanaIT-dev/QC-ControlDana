import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { loadConfig } from '@sgr-registry/config';
import type { AuthenticatedUser } from './authenticated-user.js';
import { AuthService, toSafeProfile } from './auth.service.js';
import { AuthenticationGuard } from './authentication.guard.js';
import { BrowserOriginGuard } from './browser-origin.guard.js';
import { clearSessionCookie, sessionCookieSecure, setSessionCookie } from './cookie.js';
import { CsrfGuard } from './csrf.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard.js';

function writeSessionCookie(reply: FastifyReply, sessionId: string): void {
  const config = loadConfig();
  setSessionCookie(reply, sessionId, {
    secure: sessionCookieSecure(config.NODE_ENV),
    maxAgeSeconds: config.SESSION_ABSOLUTE_LIFETIME_SECONDS,
  });
}

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard)
  async login(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReturnType<typeof toSafeProfile>> {
    const { profile, sessionId } = await this.authService.login(request.body, request);
    writeSessionCookie(reply, sessionId);
    return profile;
  }

  @Get('me')
  @UseGuards(AuthenticationGuard, CapabilityGuard)
  @RequireCapability('VIEW_OWN_PROFILE')
  me(@CurrentUser() user: AuthenticatedUser): ReturnType<typeof toSafeProfile> {
    return this.authService.me(user);
  }

  @Get('capabilities')
  @UseGuards(AuthenticationGuard)
  capabilities(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.capabilities(user);
  }

  @Post('change-password')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard, CapabilityGuard)
  @RequireCapability('CHANGE_OWN_PASSWORD')
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ReturnType<typeof toSafeProfile>> {
    const { profile, sessionId } = await this.authService.changePassword(
      user,
      request.body,
      request,
    );
    writeSessionCookie(reply, sessionId);
    return profile;
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ ok: true }> {
    await this.authService.logout(user, request);
    clearSessionCookie(reply, sessionCookieSecure(loadConfig().NODE_ENV));
    return { ok: true };
  }

  @Post('logout-all')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  async logoutAll(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ ok: true }> {
    await this.authService.logoutAll(user, request);
    clearSessionCookie(reply, sessionCookieSecure(loadConfig().NODE_ENV));
    return { ok: true };
  }

  @Get('sessions')
  @UseGuards(AuthenticationGuard)
  listSessions(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listSessions(user);
  }

  @Delete('sessions/:sessionId')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ ok: true }> {
    const result = await this.authService.revokeSession(user, sessionId, request);
    if (result.current) {
      clearSessionCookie(reply, sessionCookieSecure(loadConfig().NODE_ENV));
    }
    return { ok: true };
  }

  @Get('mfa')
  @UseGuards(AuthenticationGuard)
  mfaStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.mfaStatus(user);
  }

  @Post('mfa/setup')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  beginMfa(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ): Promise<{ otpauthUrl: string; secret: string }> {
    return this.authService.beginMfa(user, request.body, request);
  }

  @Post('mfa/confirm')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  confirmMfa(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ): Promise<{ recoveryCodes: string[] }> {
    return this.authService.confirmMfa(user, request.body, request);
  }

  @Post('mfa/disable')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  async disableMfa(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ): Promise<{ ok: true }> {
    await this.authService.disableMfa(user, request.body, request);
    return { ok: true };
  }

  @Post('mfa/recovery-codes')
  @HttpCode(200)
  @UseGuards(BrowserOriginGuard, AuthenticationGuard, CsrfGuard)
  regenerateRecoveryCodes(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: FastifyRequest,
  ): Promise<{ recoveryCodes: string[] }> {
    return this.authService.regenerateRecoveryCodes(user, request.body, request);
  }
}
