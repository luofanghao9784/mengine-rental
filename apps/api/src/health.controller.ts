import { Controller, Get } from '@nestjs/common';
import { Public } from './common/tenant.context';

@Controller('api/v1')
export class HealthController {
  @Public()
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
