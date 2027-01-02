/** World-card flexibility. Values are fractions of plant height, not absolute
 * metres; the crown interval keeps woody stems rigid under wind and impact. */
export type PlantMotionProfile={sway:number;gust:number;start:number;end:number;storm:number;period:number;rows:number;columns:number};
const profiles:Record<string,PlantMotionProfile>={
  herb_grass:{sway:.13,gust:.55,start:0,end:.25,storm:.58,period:2.3,rows:4,columns:3},
  flower_bloom:{sway:.15,gust:.46,start:0,end:.32,storm:.48,period:2.8,rows:4,columns:3},
  berry_bush:{sway:.055,gust:.24,start:.13,end:.47,storm:.24,period:3.0,rows:5,columns:4},
  young_tree:{sway:.023,gust:.115,start:.50,end:.75,storm:.085,period:3.6,rows:6,columns:5},
};
export function plantMotionProfile(key:string):PlantMotionProfile{return profiles[key]??profiles.herb_grass;}
