// 黑流树海 · 校队复仇战：寒哥支线；持有校队证章时通过对话进入。
import { registerSpace } from '../SpaceRegistry';
import { createSchoolRevengeSpace } from '../school/SchoolRevengeSpace';

registerSpace({
  id: 'school_revenge',
  title: '黑流树海 · 校队复仇战',
  hint: '击败鹰叫网络邪恶校队，为寒哥报仇',
  factory: createSchoolRevengeSpace,
});
