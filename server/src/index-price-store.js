import { tx } from './db.js';

// A price observation is not a trade. Preserve observed OHLC across recorder
// restarts, while leaving all traded-size and order-flow fields unavailable.
export class IndexPriceWriter {
  constructor(db) {
    this.db=db;
    this.second=db.prepare(`INSERT INTO sec(sym,t,o,h,l,c,v,bv,sv,n,fp) VALUES(?,?,?,?,?,?,NULL,NULL,NULL,0,NULL)
      ON CONFLICT(sym,t) DO UPDATE SET h=MAX(sec.h,excluded.h),l=MIN(sec.l,excluded.l),c=excluded.c`);
    this.minute=db.prepare(`INSERT INTO broker_min(sym,t,o,h,l,c,v,oi) VALUES(?,?,?,?,?,?,NULL,NULL)
      ON CONFLICT(sym,t) DO UPDATE SET h=MAX(broker_min.h,excluded.h),l=MIN(broker_min.l,excluded.l),c=excluded.c,v=NULL,oi=NULL`);
  }
  write(symbol, observation) {
    tx(this.db,()=>{
      const second=observation.second,minute=observation.bar;
      this.second.run(symbol,second.t,second.o,second.h,second.l,second.c);
      this.minute.run(symbol,minute.t,minute.o,minute.h,minute.l,minute.c);
    });
  }
}
