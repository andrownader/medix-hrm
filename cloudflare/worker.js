import { Hrm } from './hrm-object.js';

export { Hrm };

export default {
  fetch(request, env) {
    const name = env.HRM_OBJECT_NAME || 'main';
    return env.HRM.getByName(name, { locationHint: 'weur' }).fetch(request);
  },
};
