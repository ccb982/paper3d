import * as THREE from 'three';
import type {FrameAssetSource} from '../../services/fx/AssetSource';
import {FrameAnimatorBase} from '../../services/fx/FrameAnimatorBase';
import {FTXQuad} from '../../services/render/FTXQuad';
import {EquipmentLayer} from '../../systems/itemPlayback/EquipmentLayer';
import type {GameSession} from '../../core/Session';
import {PLAYER_SPRITE_WIDTH,PLAYER_ANIM_MAP} from '../../entity/player/Player';
import {CharacterController} from '../../systems/player/CharacterController';
import type {InputActions} from '../../platform/input/InputActions';
import type {CameraFrame} from '../../services/camera/CameraController';

/** The same FTX renderer, frame animator, equipment layer and scale as the world
 * player; a local scene owns only the pose, never duplicate textures or inventory. */
export class SpacePlayerView {
  readonly quad:FTXQuad;
  readonly mesh:THREE.Mesh;
  private readonly anim:FrameAnimatorBase;
  private readonly equipment:EquipmentLayer;
  private readonly ray=new THREE.Raycaster();
  private readonly center=new THREE.Vector2();
  readonly controller:CharacterController;
  private loadout='';
  constructor(scene:THREE.Scene,asset:FrameAssetSource,private readonly session?:GameSession|null){
    this.quad=new FTXQuad(scene,asset);
    const frame=(asset as unknown as {frames?:{bbox:{w:number;h:number}}[]}).frames?.[0]?.bbox;
    if(frame)this.quad.setFrameMapping({width:frame.w,height:frame.h},{x:0,y:0,w:frame.w,h:frame.h});
    this.quad.setScaleKeepAspect(PLAYER_SPRITE_WIDTH);
    this.mesh=this.quad.meshObject!;
    this.mesh.name='space-player-ftx';
    this.anim=new FrameAnimatorBase(asset,{facing:'后'});
    this.anim.goto('后0');
    this.controller=new CharacterController(this.anim,PLAYER_ANIM_MAP);
    this.equipment=new EquipmentLayer(scene,this.mesh,()=>this.anim.state.facing==='后'?'后':'前',()=>this.anim.currentFrameName());
  }
  control(dt:number,input:InputActions,frame:CameraFrame,speed:number){
    this.controller.moveSpeed=speed;this.controller.update(dt,input,frame);
    return this.controller.moveDir;
  }
  get jumpHeight(){return this.controller.getHeightOffset();}
  update(dt:number,p:THREE.Vector3,camera:THREE.PerspectiveCamera,firstPerson:boolean){
    const slots=(this.session?.player.slots??[]).filter((s):s is string=>!!s);
    const signature=slots.join('|');
    if(signature!==this.loadout){this.loadout=signature;void this.equipment.apply(slots);}
    this.anim.update(dt);
    this.quad.setPosition(p.x,p.y,p.z);this.quad.setBillboard(camera);
    this.quad.setFlip(this.anim.state.flipX,this.anim.state.flipY);
    this.quad.render(this.anim.state);
    // In first person or when staring directly down at one's sprite, the player
    // cannot occlude the exact same camera ray used by the shooting/mining code.
    this.quad.setVisible(!firstPerson);this.mesh.updateMatrixWorld(true);
    this.ray.setFromCamera(this.center,camera);
    if(!firstPerson&&this.ray.intersectObject(this.mesh,false).length)this.quad.setVisible(false);
    this.equipment.update(dt,camera);
  }
  dispose(){this.equipment.dispose();this.anim.dispose();this.quad.dispose();}
}
