//! Independent execution metadata. The input and its windows are owned by the job.
use sea_orm::entity::prelude::*;

#[sea_orm::model]
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "analysis_jobs")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub parent_run_id: Option<String>,
    pub call_id: Option<String>,
    pub batch_id: Option<String>,
    pub status: String,
    pub generation: i64,
    pub dispatch_after: i64,
    pub checkpoint: Option<Json>,
    pub budget: Json,
    pub result: Option<Json>,
    pub failure: Option<Json>,
    pub created_at: String,
    pub finished_at: Option<String>,
}
impl ActiveModelBehavior for ActiveModel {}
