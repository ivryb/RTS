import * as THREE from "three";

export type Team = "friendly" | "hostile";

/** Linear paint for armor panels, and the light of a team's lamps. */
const TEAM_COLORS = {
  friendly: { paint: new THREE.Color(0x4a7f86), lamp: new THREE.Color(0x58e2ee) },
  hostile: { paint: new THREE.Color(0x94351f), lamp: new THREE.Color(0xff5426) },
} satisfies Record<Team, { paint: THREE.Color; lamp: THREE.Color }>;

/** The luminance of the models' ivory armor, which the paint replaces at equal brightness. */
const IVORY = 0.6;

const paintArmor = (panels: string) => /* glsl */ `
#include <map_fragment>
// Only ivory armor inside the panels takes paint; joints, grime and dark metal keep their own color.
float teamLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
vec3 p = vTeamPosition;
// Judged on the texture alone: a charred wreck tints the whole material dark, and must keep its paint.
float teamIvory = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
float teamPaint = (${panels}) ? smoothstep(0.16, 0.34, teamIvory) : 0.0;
diffuseColor.rgb = mix(diffuseColor.rgb, uTeamPaint * (teamLuma / ${IVORY.toFixed(2)}), teamPaint);
`;

// The Ghostrunner's armor is lit mostly by its emissive map, so that takes the paint too.
// Everywhere else what glows blue is a lamp.
const paintLamps = /* glsl */ `
#include <emissivemap_fragment>
float teamGlow = dot(totalEmissiveRadiance, vec3(0.2126, 0.7152, 0.0722));
totalEmissiveRadiance = totalEmissiveRadiance.b > totalEmissiveRadiance.r * 1.5
  ? uTeamLamp * teamGlow * 1.6
  : mix(totalEmissiveRadiance, uTeamPaint * (teamGlow / ${IVORY.toFixed(2)}), teamPaint);
`;

/**
 * A copy of a model's material with its team's armor panels. `panels` is a GLSL condition on
 * `p`, a point of the mesh's own geometry, so the paint stays put on a skinned or turning part.
 * Both teams share one program, and further clones of the copy keep the paint.
 */
export const paintForTeam = (source: THREE.Material, panels: string, team: Team): THREE.Material => {
  const dress = (material: THREE.Material) => {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTeamPaint = { value: TEAM_COLORS[team].paint };
      shader.uniforms.uTeamLamp = { value: TEAM_COLORS[team].lamp };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vTeamPosition;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTeamPosition = position;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vTeamPosition;\nuniform vec3 uTeamPaint;\nuniform vec3 uTeamLamp;")
        .replace("#include <map_fragment>", paintArmor(panels))
        .replace("#include <emissivemap_fragment>", paintLamps);
    };
    material.customProgramCacheKey = () => `team-paint ${panels}`;
    // `Material.clone` leaves shader patches behind, and wreck charring and track belts both clone.
    const { clone } = Object.getPrototypeOf(material) as THREE.Material;
    material.clone = () => dress(clone.call(material)) as never;
    return material;
  };
  return dress(source.clone());
};
