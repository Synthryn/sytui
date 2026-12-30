use std::collections::BTreeMap;

use sytui_protocol::{Mutation, PropertyValue};

use super::Engine;
use super::style_capture_tests::{batch, handle, text};
use crate::LayoutViewport;
use crate::layout_mapping::LayoutMapper;

/// Deterministic xorshift so a failing seed reproduces.
struct Rng(u64);

impl Rng {
    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % u64::try_from(bound).expect("bound")).expect("index")
    }
}

#[derive(Clone, Copy)]
struct Scene {
    id: u64,
    parent: u64,
    is_text: bool,
    children: usize,
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn random_style(rng: &mut Rng, node: u64) -> Mutation {
    let cells = i64::try_from(rng.below(12) + 1).expect("cells");
    match rng.below(9) {
        0 => style(node, "width", PropertyValue::Integer(cells)),
        1 => style(node, "height", PropertyValue::Integer(cells)),
        2 => style(node, "width", PropertyValue::Text(text("percent:5000"))),
        3 => style(node, "padding", PropertyValue::Integer(cells % 3)),
        4 => style(node, "gap", PropertyValue::Integer(cells % 3)),
        5 => style(node, "direction", PropertyValue::Text(text(["row", "column"][rng.below(2)]))),
        6 => style(node, "overflow", PropertyValue::Text(text(["scroll", "clip"][rng.below(2)]))),
        7 => {
            style(node, "position", PropertyValue::Text(text(["relative", "fixed"][rng.below(2)])))
        }
        _ => Mutation::RemoveStyle { handle: handle(node), name: text("width") },
    }
}

fn random_operations(rng: &mut Rng, scenes: &mut Vec<Scene>, next_id: &mut u64) -> Vec<Mutation> {
    let views: Vec<u64> =
        scenes.iter().filter(|scene| !scene.is_text).map(|scene| scene.id).collect();
    let target = views[rng.below(views.len())];
    match rng.below(7) {
        0 | 1 => {
            let id = *next_id;
            *next_id += 1;
            scenes.push(Scene { id, parent: target, is_text: false, children: 0 });
            if let Some(parent) = scenes.iter_mut().find(|scene| scene.id == target) {
                parent.children += 1;
            }
            vec![Mutation::CreateView { handle: handle(id), parent: handle(target) }]
        }
        2 => {
            let id = *next_id;
            *next_id += 1;
            scenes.push(Scene { id, parent: target, is_text: true, children: 0 });
            if let Some(parent) = scenes.iter_mut().find(|scene| scene.id == target) {
                parent.children += 1;
            }
            vec![Mutation::CreateText {
                handle: handle(id),
                parent: handle(target),
                text: text("streamed words that wrap"),
            }]
        }
        3 => {
            let texts: Vec<u64> =
                scenes.iter().filter(|scene| scene.is_text).map(|scene| scene.id).collect();
            if texts.is_empty() {
                return vec![random_style(rng, target)];
            }
            let node = texts[rng.below(texts.len())];
            vec![Mutation::SetText {
                handle: handle(node),
                text: text(&format!("tick {} words", rng.below(1000))),
            }]
        }
        4 => {
            let leaves: Vec<Scene> = scenes
                .iter()
                .copied()
                .filter(|scene| scene.id != 1 && scene.children == 0)
                .collect();
            if leaves.is_empty() {
                return vec![random_style(rng, target)];
            }
            let moved = leaves[rng.below(leaves.len())];
            let destination = views[rng.below(views.len())];
            if destination == moved.id {
                return vec![random_style(rng, target)];
            }
            for scene in scenes.iter_mut() {
                if scene.id == moved.parent {
                    scene.children -= 1;
                }
                if scene.id == destination {
                    scene.children += 1;
                }
                if scene.id == moved.id {
                    scene.parent = destination;
                }
            }
            vec![
                Mutation::Remove { parent: handle(moved.parent), child: handle(moved.id) },
                Mutation::Append { parent: handle(destination), child: handle(moved.id) },
            ]
        }
        _ => vec![random_style(rng, target)],
    }
}

#[test]
fn incremental_mapping_equals_full_mapping_over_random_mutations() {
    let mut reused_steps = 0;
    for seed in 1..=24_u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut engine = Engine::new();
        let mut scenes = vec![Scene { id: 1, parent: 0, is_text: false, children: 0 }];
        let mut next_id = 2;
        let mut transaction = 1;
        engine
            .apply_batch(&batch(transaction, vec![Mutation::CreateRoot { handle: handle(1) }]))
            .expect("root");
        for step in 0..40 {
            let operations = random_operations(&mut rng, &mut scenes, &mut next_id);
            transaction += 1;
            engine.apply_batch(&batch(transaction, operations)).expect("random mutation applies");
            let viewport = if step % 11 == 10 {
                LayoutViewport { columns: 50, rows: 20 }
            } else {
                LayoutViewport { columns: 40, rows: 12 }
            };
            let layout_mapper = LayoutMapper::new(engine.state.layout_limits());
            let dirty = engine.state.layout_dirty_ids();
            let (incremental, mapped) = layout_mapper
                .map_state_with_count(
                    &engine.state,
                    &BTreeMap::new(),
                    viewport,
                    engine
                        .state
                        .layout_cache
                        .mapping_base((viewport, crate::LayoutUnits::CELL), &dirty),
                )
                .expect("incremental mapping");
            let (full, full_count) = layout_mapper
                .map_state_with_count(&engine.state, &BTreeMap::new(), viewport, None)
                .expect("full mapping");
            assert_eq!(incremental, full, "seed {seed} step {step}");
            reused_steps += usize::from(mapped < full_count);
            engine.layout(viewport).expect("layout");
        }
    }
    assert!(reused_steps > 100, "incremental mapping reused subtrees in {reused_steps} steps");
}
