import { Controller, Get, StreamableFile } from '@nestjs/common';
import { createReadStream } from 'fs';
import { join } from 'path';

@Controller()
export class PortalController {
  @Get()
  getPortal(): StreamableFile {
    const indexPath = join(process.cwd(), 'public', 'index.html');
    return new StreamableFile(createReadStream(indexPath), { type: 'text/html' });
  }
}
