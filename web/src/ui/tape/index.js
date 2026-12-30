import { hub } from '../../data/hub.js';
import { TapeView } from './panel.js';

export class TapePanel extends TapeView {
  constructor(dock) { super(dock, hub); }
}
