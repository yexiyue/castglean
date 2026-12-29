//! 续跑、局部重做和重录的输入比对。来源单元只借用一次，沿用范围按新计划顺序排列。
use super::{
    plan::{Plan, UnitConfig},
    store,
    types::*,
};
use crate::database::entity::{chapter_audio_run as run, chapter_audio_unit as unit};
use std::collections::{HashMap, HashSet};

/// 派生范围：沿用单元与实际需要合成的单元。
#[derive(Debug)]
pub(super) struct RedoScope<'a> {
    source_units: &'a [unit::Model],
    /// (计划下标, 沿用的来源单元)，只包含有声单元。
    inherited: Vec<(usize, &'a unit::Model)>,
    /// 需要合成的有声单元的计划下标。
    redo_indexes: Vec<u32>,
}

impl<'a> RedoScope<'a> {
    fn new(source_units: &'a [unit::Model]) -> Self {
        Self {
            source_units,
            inherited: Vec::new(),
            redo_indexes: Vec::new(),
        }
    }

    pub(super) fn source_units(&self) -> &[unit::Model] {
        self.source_units
    }

    pub(super) fn inherited(&self) -> &[(usize, &unit::Model)] {
        &self.inherited
    }

    pub(super) fn redo_indexes(&self) -> &[u32] {
        &self.redo_indexes
    }

    pub(super) fn summary(&self) -> ChapterAudioRedo {
        ChapterAudioRedo {
            inheritable_units: self.inherited.len() as u32,
            redo_units: self.redo_indexes.len() as u32,
            redo_indexes: self.redo_indexes.clone(),
        }
    }
}

/// Only audio from the same immutable source and production mode can be reused.
pub(super) fn same_inputs(source: &run::Model, plan: &Plan) -> bool {
    source.mode == plan.mode().as_str()
        && source.source_id == plan.source_id
        && source.source_sha256 == plan.source_sha256
}

pub(super) fn redo_scope<'a>(
    source: &run::Model,
    source_units: &'a [unit::Model],
    plan: &Plan,
    has_audio: impl Fn(&unit::Model) -> bool,
) -> RedoScope<'a> {
    let compatible = same_inputs(source, plan);
    let start = store::chapter_start(source_units);
    let by_range: HashMap<_, _> = source_units
        .iter()
        .map(|unit| ((unit.range_start, unit.range_end), unit))
        .collect();
    let mut scope = RedoScope::new(source_units);
    for (index, planned) in plan.units.iter().enumerate() {
        let Some(requested) = &planned.config else {
            continue;
        };
        let previous = by_range.get(&(planned.range.start as i32, planned.range.end as i32));
        match previous.copied() {
            Some(unit)
                if compatible
                    && unit.status == "done"
                    && unit.voice == planned.voice
                    && store::unit_config(source, unit, start)
                        .is_some_and(|config| config.matches_plan(requested))
                    && has_audio(unit) =>
            {
                scope.inherited.push((index, unit));
            }
            _ => scope.redo_indexes.push(index as u32),
        }
    }
    scope
}

/// 重录范围：指定的有声单元重新合成，其余有声单元全部沿用。
pub(super) fn retake_scope<'a>(
    source_units: &'a [unit::Model],
    units: &[u32],
) -> Result<RedoScope<'a>, ChapterAudioError> {
    let mut scope = RedoScope::new(source_units);
    let mut requested: HashSet<_> = units.iter().copied().collect();
    for (index, unit) in source_units.iter().enumerate() {
        if unit.status != "done" {
            continue;
        }
        if requested.remove(&(index as u32)) {
            scope.redo_indexes.push(index as u32);
        } else {
            scope.inherited.push((index, unit));
        }
    }
    if scope.redo_indexes.is_empty() || !requested.is_empty() {
        return Err(ChapterAudioError::InvalidData);
    }
    Ok(scope)
}

pub(super) fn plan_matches(row: &run::Model, plan: &Plan, units: &[unit::Model]) -> bool {
    matches_units(row, plan, units, |saved, planned| {
        saved.matches_plan(planned)
    })
}

/// Continuing a listening job keeps its frozen directions even when the book
/// preference or classifier availability changed. New recordings compare style.
pub(super) fn listening_matches(row: &run::Model, plan: &Plan, units: &[unit::Model]) -> bool {
    let resuming = can_resume(row);
    matches_units(row, plan, units, |mut saved, planned| {
        // Compare identities here. Admission restores and rechecks the actual
        // CUDA device before a stopped run can be queued again.
        if resuming && saved.engine.device == crate::engine::InferenceDevice::Cuda {
            saved.engine.device = planned.engine.device;
        }
        saved.engine == planned.engine && saved.reference == planned.reference
    })
}

fn matches_units(
    row: &run::Model,
    plan: &Plan,
    units: &[unit::Model],
    compatible: impl Fn(UnitConfig, &UnitConfig) -> bool,
) -> bool {
    let start = store::chapter_start(units);
    same_inputs(row, plan)
        && row.analysis_version_id == plan.version_id
        && units.len() == plan.units.len()
        && units.iter().zip(&plan.units).all(|(unit, planned)| {
            unit.range_start == planned.range.start as i32
                && unit.range_end == planned.range.end as i32
                && unit.voice == planned.voice
                && unit.target_kind == planned.target.columns().0
                && unit.character_id == planned.target.columns().1
                && match &planned.config {
                    Some(expected) => store::unit_config(row, unit, start)
                        .is_some_and(|config| compatible(config, expected)),
                    None => unit.status == "empty" && unit.config.is_none(),
                }
        })
}

/// 终态任务是否可以续跑：冻结输入与单元计划必须与当前计划完全一致。
pub(super) fn resumable(row: &run::Model, plan: &Plan, units: &[unit::Model]) -> bool {
    can_resume(row) && plan_matches(row, plan, units)
}

pub(super) fn can_resume(row: &run::Model) -> bool {
    ChapterAudioStatus::parse(&row.status)
        .is_some_and(|status| !status.active() && status != ChapterAudioStatus::Succeeded)
}
