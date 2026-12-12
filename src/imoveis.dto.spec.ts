import { plainToInstance } from 'class-transformer';
import { BboxQueryDto, ExportQueryDto, PaginationQueryDto } from './imoveis.dto';

describe('Imoveis query DTO transformations', () => {
  it('normalizes pagination, filter enums, and boolean strings', () => {
    const query = plainToInstance(PaginationQueryDto, {
      page: '3',
      limit: '25',
      status: 'at',
      tipo: 'iru',
      pequenoProdutor: 'true',
    });

    expect(query).toMatchObject({
      page: 3,
      limit: 25,
      status: 'AT',
      tipo: 'IRU',
      pequenoProdutor: true,
    });
  });

  it('preserves invalid integers for validation and maps false boolean strings', () => {
    const query = plainToInstance(PaginationQueryDto, {
      page: 'not-a-number',
      limit: '',
      status: 12,
      pequenoProdutor: 'false',
    });

    expect(query.page).toBe('not-a-number');
    expect(query.limit).toBeUndefined();
    expect(query.status).toBe(12);
    expect(query.pequenoProdutor).toBe(false);
  });

  it('normalizes export format defaults and numeric bounding-box parameters', () => {
    expect(plainToInstance(ExportQueryDto, {}).format).toBe('geojson');
    expect(plainToInstance(ExportQueryDto, { format: 'csv' }).format).toBe('csv');
    expect(plainToInstance(BboxQueryDto, {
      minLon: '-35.6',
      minLat: '-8.8',
      maxLon: '-35.5',
      maxLat: '-8.7',
    }).minLon).toBe(-35.6);
  });
});
