// The creators' last step shows the finished sheet. In MundusMaker that is a drawn page; here
// it is this site's own sheet, just as the character's page will show it.
import { sheetView } from '../../sheet.js';
import { fromCreator } from '../../importers.js';

export const sheetPreview = (system, data) => sheetView({ system, data: fromCreator(system, 'Preview', data).data }, { preview: true }).node;
